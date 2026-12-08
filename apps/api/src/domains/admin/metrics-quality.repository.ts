import { sql } from 'kysely';
import { Value } from 'typebox/value';
import { MetricsQualityDay, type QualityBreakdown } from '@voiceroom/shared/contracts/metrics';
import type { Database } from '../../platform/db/kysely.ts';
import { classifyHistoryRoom } from '../rooms/room-classification.policy.ts';
import { minuteQuality, QUALITY_SAMPLE_COLUMNS, qualityInputOf } from './admin-rooms.repository.ts';
import {
  calendarDate,
  calendarDay,
  FIRST_DAY,
  FREEZE_GRACE_DAYS,
  DAY_MS,
  METRICS_DEFINITION,
  METRICS_TIMEZONE,
  metricsCoverage,
  moscowDay,
  moscowMidnight
} from './metrics-calendar.policy.ts';
import { qualityAccumulator } from './metrics-quality.policy.ts';
import type { HistoryCutoffs } from './metrics-history.repository.ts';

// The minute sample schema was introduced on October 31. Earlier stays still
// contribute time, with partial sample coverage.
const SAMPLE_COVERAGE_START = Date.parse('2026-10-31T12:00:00Z');
const QUALITY_VERSION = METRICS_DEFINITION;
const BATCH_DAYS = 7;

type ScrubMarkers = { accounts_scrubbed_through: Date | null } | undefined;
type Dimensions = Pick<QualityBreakdown, 'client' | 'region' | 'roomKind'>;

function qualityStays(db: Database) {
  return db.selectFrom('voice_sessions as s').leftJoin('rooms as r', 'r.id', 's.room_id');
}

export const qualityPresenceStart = sql<Date | null>`CASE WHEN s.metrics_admission_tracked
  THEN s.metrics_admitted_at ELSE coalesce(s.metrics_admitted_at, s.joined_at) END`;
export const qualityPresenceEnd = sql<Date>`coalesce(s.metrics_left_at, s.left_at)`;

const dimensionColumns = [
  's.client',
  's.media_region',
  's.metrics_room_kind',
  's.room_kind',
  'r.kind',
  'r.is_static'
] as const;

function dimensions(row: {
  client: string | null;
  media_region: string | null;
  metrics_room_kind: string | null;
  room_kind: string | null;
  kind: string | null;
  is_static: boolean | null;
}): Dimensions {
  const { client, media_region: region } = row;
  return {
    client:
      client === 'desktop_app' || client === 'browser'
        ? client
        : client === 'mobile' || client === 'mobile_app'
          ? 'mobile'
          : 'unknown',
    region: region === 'spb' || region === 'moscow' ? region : 'unknown',
    roomKind:
      classifyHistoryRoom(row.metrics_room_kind, null) ??
      classifyHistoryRoom(row.kind, row.is_static) ??
      classifyHistoryRoom(row.room_kind, null) ??
      'unknown'
  };
}

function openDay(day: number, asOf: Date) {
  const total = qualityAccumulator();
  const groups = new Map<string, { dimensions: Dimensions; totals: ReturnType<typeof qualityAccumulator> }>();
  const coverage = metricsCoverage(moscowMidnight(day), moscowMidnight(day + 1), SAMPLE_COVERAGE_START, +asOf);
  function group(dims: Dimensions) {
    const key = [dims.client, dims.region, dims.roomKind].join('/');
    let current = groups.get(key);
    if (!current) {
      current = { dimensions: dims, totals: qualityAccumulator() };
      groups.set(key, current);
    }
    return current.totals;
  }
  return {
    total,
    group,
    coverage,
    report(): MetricsQualityDay {
      return {
        date: calendarDate(day),
        frozen: false,
        asOf: asOf.toISOString(),
        timezone: METRICS_TIMEZONE,
        definitionVersion: QUALITY_VERSION,
        coverage,
        totals: total.totals(),
        breakdowns: [...groups.entries()]
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([, group]) => ({ ...group.dimensions, ...group.totals.totals() }))
      };
    }
  };
}

async function fillDays(
  db: Database,
  days: Map<number, ReturnType<typeof openDay>>,
  first: number,
  last: number,
  asOf: Date,
  guard: ScrubMarkers
) {
  const from = new Date(moscowMidnight(first));
  const through = new Date(moscowMidnight(last + 1));
  const stays = await qualityStays(db)
    .select([
      ...dimensionColumns,
      's.joined_at',
      qualityPresenceStart.as('presence_start'),
      qualityPresenceEnd.as('presence_end'),
      sql<boolean>`s.room_id IS NULL`.as('room_scrubbed')
    ])
    .where('s.joined_at', '<', through)
    .where('s.left_at', '>=', from)
    .where('s.left_at', '<=', asOf)
    .where(qualityPresenceStart, '<', through)
    .where(qualityPresenceEnd, '>=', from)
    .execute();
  for (const row of stays) {
    if (row.presence_start === null) continue;
    const joined = +row.presence_start;
    const left = +row.presence_end;
    const breakdown = dimensions(row);
    const alreadyScrubbed =
      row.room_scrubbed ||
      (row.client === null &&
        guard?.accounts_scrubbed_through != null &&
        +row.joined_at <= +guard.accounts_scrubbed_through);
    for (
      let day = Math.max(first, moscowDay(joined));
      day <= Math.min(last, moscowDay(Math.max(joined, left - 1)));
      day++
    ) {
      const current = days.get(day);
      if (!current) continue;
      const ms = Math.max(0, Math.min(left, moscowMidnight(day + 1)) - Math.max(joined, moscowMidnight(day)));
      current.total.addStay(ms);
      current.group(breakdown).addStay(ms);
      if (alreadyScrubbed) current.coverage.partial = true;
    }
  }

  const samples = await qualityStays(db)
    .innerJoin('voice_session_samples as m', 'm.stay_id', 's.id')
    .select([...dimensionColumns, ...QUALITY_SAMPLE_COLUMNS, 'm.at', 'm.polls_good', 'm.polls_unstable', 'm.polls_bad'])
    .where('m.at', '>=', from)
    .where('m.at', '<', through)
    .where('m.at', '<=', asOf)
    .where('s.left_at', '<=', asOf)
    .execute();
  for (const row of samples) {
    const current = days.get(moscowDay(+row.at));
    if (!current) continue;
    const quality = minuteQuality(qualityInputOf(row));
    const values = {
      uplinkLossPct: quality.uplinkLossPct,
      jitterBufferMs: quality.jitterBufferMs,
      rttMs: quality.rttMs,
      concealedPct: quality.heard?.concealedPct ?? null,
      gapsPerMin: quality.heard?.gapsPerMin ?? null
    };
    const polls = { good: row.polls_good, unstable: row.polls_unstable, bad: row.polls_bad };
    current.total.addSample(values, polls);
    current.group(dimensions(row)).addSample(values, polls);
  }
}

export async function readQualityDays(db: Database, first: number, last: number, asOf: Date, guard: ScrubMarkers) {
  const snapshots = await db
    .selectFrom('metrics_voice_quality_days')
    .selectAll()
    .select(sql<string>`to_char(day, 'YYYY-MM-DD')`.as('date'))
    .where('definition_version', '=', QUALITY_VERSION)
    .where('day', '>=', sql<Date>`${calendarDate(first)}::date`)
    .where('day', '<=', sql<Date>`${calendarDate(last)}::date`)
    .execute();
  const frozen = new Map(
    snapshots.map((row) => {
      const snapshot = {
        date: row.date,
        frozen: true,
        asOf: row.as_of.toISOString(),
        timezone: row.timezone,
        definitionVersion: row.definition_version,
        coverage: row.coverage,
        totals: row.totals,
        breakdowns: row.breakdowns
      };
      if (!Value.Check(MetricsQualityDay, snapshot)) throw new Error('Invalid stored voice quality day');
      return [calendarDay(row.date), snapshot];
    })
  );
  const days = new Map<number, ReturnType<typeof openDay>>();
  for (let day = first; day <= last; day++) {
    if (!frozen.has(day)) days.set(day, openDay(day, asOf));
  }
  const live = [...days.keys()].filter((day) => day >= FIRST_DAY);
  for (let index = 0; index < live.length;) {
    const start = live[index];
    if (start === undefined) break;
    let end = start;
    while (live[index + 1] === end + 1 && end - start + 1 < BATCH_DAYS) {
      end += 1;
      index += 1;
    }
    await fillDays(db, days, start, end, asOf, guard);
    index += 1;
  }
  const report: MetricsQualityDay[] = [...frozen.values(), ...[...days.values()].map((day) => day.report())];
  return report.sort((a, b) => a.date.localeCompare(b.date));
}

async function planQualityFreeze(db: Database, before: Date, { asOf, voiceBefore, activityBefore }: HistoryCutoffs) {
  const completedLast = moscowDay(+asOf - FREEZE_GRACE_DAYS * DAY_MS) - 1;
  const days = new Set<number>();
  const addRange = (first: number, last: number) => {
    for (let day = Math.max(FIRST_DAY, first); day <= Math.min(completedLast, last); day++) days.add(day);
  };
  addRange(FIRST_DAY, moscowDay(+before - 1));
  const affected = await db
    .selectFrom('voice_sessions as s')
    .select([
      qualityPresenceStart.as('joined'),
      qualityPresenceEnd.as('ended'),
      (eb) =>
        eb
          .selectFrom('voice_session_samples')
          .select((sub) => sub.fn.min('at').as('at'))
          .whereRef('stay_id', '=', 's.id')
          .as('first_sample'),
      (eb) =>
        eb
          .selectFrom('voice_session_samples')
          .select((sub) => sub.fn.max('at').as('at'))
          .whereRef('stay_id', '=', 's.id')
          .as('last_sample')
    ])
    .where((eb) =>
      eb.or([
        ...(voiceBefore ? [eb.and([eb('s.room_id', 'is not', null), eb('s.joined_at', '<', voiceBefore)])] : []),
        ...(activityBefore
          ? [
              eb.and([
                eb('s.client', 'is not', null),
                eb('s.joined_at', '<', sql<Date>`(${activityBefore}::date)::timestamp AT TIME ZONE 'Europe/Moscow'`)
              ])
            ]
          : [])
      ])
    )
    .where(sql<boolean>`metrics_voice_scrub_completed(to_jsonb(s), ${asOf})`)
    .execute();
  for (const { joined, ended, first_sample, last_sample } of affected) {
    if (joined) addRange(moscowDay(+joined), moscowDay(Math.max(+joined, +ended - 1)));
    if (first_sample && last_sample) addRange(moscowDay(+first_sample), moscowDay(+last_sample));
  }
  return [...days].sort((a, b) => a - b);
}

export async function materializeQuality(db: Database, before: Date, cutoffs: HistoryCutoffs, guard: ScrubMarkers) {
  const { asOf } = cutoffs;
  // Inserts racing an exclusive history sweep flag themselves instead of
  // waiting on the frozen rows. Account for them against the previous snapshot.
  await sql`
    UPDATE metrics_voice_quality_days AS frozen
    SET coverage = coverage || jsonb_build_object(
      'partial', true, 'late_records', coalesce((coverage->>'late_records')::integer, 0) + late.count
    )
    FROM (
      SELECT day, count(*)::integer AS count
      FROM metrics_voice_quality_days
      JOIN voice_sessions s ON day BETWEEN
        (${qualityPresenceStart} AT TIME ZONE 'Europe/Moscow')::date AND
        (greatest(${qualityPresenceStart}, ${qualityPresenceEnd} - INTERVAL '1 microsecond') AT TIME ZONE 'Europe/Moscow')::date
      WHERE definition_version = ${QUALITY_VERSION} AND s.metrics_quality_late AND s.left_at <= ${asOf}
      GROUP BY day
    ) AS late
    WHERE frozen.definition_version = ${QUALITY_VERSION} AND frozen.day = late.day
  `.execute(db);
  const days = await planQualityFreeze(db, before, cutoffs);
  const live: MetricsQualityDay[] = [];
  for (let index = 0; index < days.length;) {
    const first = days[index];
    if (first === undefined) break;
    let last = first;
    while (days[index + 1] === last + 1) {
      index++;
      last++;
    }
    live.push(...(await readQualityDays(db, first, last, asOf, guard)).filter((day) => !day.frozen));
    index++;
  }
  for (let index = 0; index < live.length; index += 500) {
    await db
      .insertInto('metrics_voice_quality_days')
      .values(
        live.slice(index, index + 500).map((day) => ({
          day: day.date,
          timezone: day.timezone,
          definition_version: day.definitionVersion,
          as_of: asOf,
          coverage: JSON.stringify(day.coverage),
          totals: JSON.stringify(day.totals),
          breakdowns: JSON.stringify(day.breakdowns)
        }))
      )
      .onConflict((conflict) => conflict.doNothing())
      .execute();
  }
}
