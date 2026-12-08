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
    .select([...dimensionColumns, 's.joined_at', 's.left_at', sql<boolean>`s.room_id IS NULL`.as('room_scrubbed')])
    .where('s.joined_at', '<', through)
    .where('s.left_at', '>=', from)
    .where('s.left_at', '<=', asOf)
    .execute();
  for (const row of stays) {
    const joined = +row.joined_at;
    const left = +row.left_at;
    const breakdown = dimensions(row);
    const alreadyScrubbed =
      row.room_scrubbed ||
      (row.client === null && guard?.accounts_scrubbed_through != null && joined <= +guard.accounts_scrubbed_through);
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

export async function planQualityFreeze(db: Database, before: Date, asOf: Date) {
  const affected = db
    .selectFrom('voice_sessions')
    .select(['id', 'joined_at', 'left_at'])
    .where('joined_at', '<', before)
    .where((eb) => eb.or([eb('room_id', 'is not', null), eb('client', 'is not', null)]));
  const [stay, sample] = await Promise.all([
    db
      .selectFrom(affected.as('s'))
      .select(sql<Date | null>`max(greatest(joined_at, left_at - interval '1 millisecond'))`.as('last'))
      .executeTakeFirstOrThrow(),
    db
      .selectFrom(affected.as('s'))
      .innerJoin('voice_session_samples as m', 'm.stay_id', 's.id')
      .select(sql<Date | null>`max(m.at)`.as('last'))
      .executeTakeFirstOrThrow()
  ]);
  const affectedLast = moscowDay(Math.max(stay.last ? +stay.last : -Infinity, sample.last ? +sample.last : -Infinity));
  const completedLast = moscowDay(+asOf - FREEZE_GRACE_DAYS * DAY_MS) - 1;
  return {
    last: Math.max(Math.min(moscowDay(+before - 1), completedLast), affectedLast),
    blocker:
      affectedLast > completedLast ? 'Voice quality history still contributes to an incomplete aggregate window' : null
  };
}

export async function materializeQuality(db: Database, last: number, asOf: Date, guard: ScrubMarkers) {
  const days = await readQualityDays(db, FIRST_DAY, last, asOf, guard);
  const live = days.filter((day) => !day.frozen);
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
