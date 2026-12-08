import { sql } from 'kysely';
import { ENTRY_SOURCES, type EntrySource } from '@voiceroom/shared/contracts/metrics';
import type { Database, DatabaseTransaction } from '../../platform/db/kysely.ts';
import { personKey } from './metrics-activity.policy.ts';
import {
  calendarDate,
  calendarDay,
  DAY_MS,
  metricsCoverage,
  METRICS_TIMEZONE,
  moscowDay,
  moscowMidnight,
  moscowWeek,
  METRICS_DEFINITION
} from './metrics-calendar.policy.ts';
import { conversionTotals, conversionWeeks, ENTRY_WINDOW_MS, LINK_DELAY_MS } from './metrics-conversion.policy.ts';

export async function readConversion(db: Database, asOf: Date) {
  const [coverage, opens, attempts, stays, creators, links, registrations] = await Promise.all([
    db
      .selectFrom('metrics_conversion_coverage')
      .selectAll()
      .select(sql<string>`to_char(week, 'YYYY-MM-DD')`.as('date'))
      .where('first_at', '<=', asOf)
      .execute(),
    db.selectFrom('metrics_link_opens').selectAll().where('at', '<=', asOf).execute(),
    db.selectFrom('metrics_voice_attempts').selectAll().where('at', '<=', asOf).orderBy('at').execute(),
    db
      .selectFrom('voice_sessions')
      .select(['room_id', 'guest_id', 'user_id', 'metrics_admitted_at', 'joined_at', 'left_at', 'metrics_left_at'])
      .where('metrics_admitted_at', 'is not', null)
      .where('room_id', 'is not', null)
      .where('left_at', '<=', asOf)
      .orderBy('metrics_admitted_at')
      .execute(),
    db.selectFrom('metrics_room_creators').selectAll().where('at', '<=', asOf).execute(),
    db.selectFrom('metrics_strong_links').selectAll().where('at', '<=', asOf).execute(),
    db.selectFrom('metrics_registration_sources').selectAll().where('at', '<=', asOf).execute()
  ]);
  const rowsByWeek = new Map(coverage.map((row) => [calendarDay(row.date), row]));
  const mapEvent = (row: (typeof opens)[number]) => ({
    person: personKey(row.namespace === 'guest' ? 'guest' : 'account', row.person_id),
    room: row.room_id,
    at: row.at.getTime()
  });
  const weeks = conversionWeeks(
    {
      opens: opens.map(mapEvent),
      attempts: attempts.map(mapEvent),
      stays: stays.flatMap((row) => {
        const person = row.user_id
          ? personKey('account', row.user_id)
          : row.guest_id
            ? personKey('guest', row.guest_id)
            : '';
        return row.room_id && row.metrics_admitted_at && person
          ? [
              {
                person,
                room: row.room_id,
                at: row.metrics_admitted_at.getTime(),
                left: (row.metrics_left_at ?? row.left_at).getTime()
              }
            ]
          : [];
      }),
      creators: creators.map((row) => ({
        person: row.person_id ? personKey(row.namespace === 'guest' ? 'guest' : 'account', row.person_id) : null,
        room: row.room_id,
        at: row.at.getTime()
      })),
      strong: links.map((row) => ({
        guest: row.guest_id,
        account: row.account_id,
        at: row.at.getTime(),
        funnelCreditFrozen: row.funnel_credit_frozen,
        roomCreditFrozen: row.room_credit_frozen
      })),
      registrations: registrations.map((row) => ({
        account: row.account_id,
        at: row.at.getTime(),
        source: ENTRY_SOURCES.find((source): source is EntrySource => source === row.source) ?? 'unknown'
      }))
    },
    asOf.getTime()
  );

  const observedFrom = Math.min(
    ...coverage.map((row) => row.first_at.getTime()),
    ...creators.map((row) => row.at.getTime()),
    ...registrations.map((row) => row.at.getTime())
  );
  return { weeks, rowsByWeek, observedFrom, stays };
}

type Conversion = Awaited<ReturnType<typeof readConversion>>;

export function conversionRow(conversion: Conversion, week: number, asOf: Date, freeze = false) {
  const start = moscowMidnight(week);
  const end = moscowMidnight(week + 7);
  const matureAt = end + ENTRY_WINDOW_MS;
  const now = asOf.getTime();
  const captured = conversion.rowsByWeek.get(week);
  return {
    week: calendarDate(week),
    definition_version: METRICS_DEFINITION,
    timezone: METRICS_TIMEZONE,
    as_of: asOf,
    mature_at: new Date(matureAt),
    frozen_at: freeze ? asOf : null,
    coverage: {
      ...metricsCoverage(start, end, conversion.observedFrom, now),
      partial: true,
      provisional: matureAt > now,
      legacyClientsUntracked: true,
      sightings: captured?.sightings ?? 0,
      identifiedSightings: captured?.identified_sightings ?? 0,
      linkOpens: captured?.link_opens ?? 0,
      identifiedLinkOpens: captured?.identified_link_opens ?? 0,
      attempts: captured?.attempts ?? 0,
      identifiedAttempts: captured?.identified_attempts ?? 0
    },
    ...conversionTotals(conversion.weeks.get(week))
  };
}

export function withLateConversionCoverage<T extends { sightings: number; linkOpens: number; attempts: number }>(
  frozen: T,
  current: ReturnType<typeof conversionRow>['coverage']
) {
  const late =
    Math.max(0, current.sightings - frozen.sightings) +
    Math.max(0, current.linkOpens - frozen.linkOpens) +
    Math.max(0, current.attempts - frozen.attempts);
  return late ? { ...frozen, late_records: late, partial: true } : frozen;
}

/** Runs under the history advisory lock before either scrub can remove inputs. */
export async function materializeConversion(trx: DatabaseTransaction, cutoff: Date, asOf: Date) {
  const [conversion, frozen] = await Promise.all([
    readConversion(trx, asOf),
    trx
      .selectFrom('metrics_conversion_weeks')
      .select(sql<string>`to_char(week, 'YYYY-MM-DD')`.as('date'))
      .where('definition_version', '=', METRICS_DEFINITION)
      .where('frozen_at', 'is not', null)
      .execute()
  ]);
  const alreadyFrozen = new Set(frozen.map((row) => row.date));
  const through = conversion.stays.reduce(
    (latest, stay) =>
      stay.joined_at < cutoff
        ? Math.max(latest, (stay.metrics_left_at ?? stay.left_at).getTime() + LINK_DELAY_MS)
        : latest,
    cutoff.getTime() + LINK_DELAY_MS
  );
  const current = moscowWeek(moscowDay(asOf.getTime()));
  const first = moscowWeek(moscowDay(conversion.observedFrom));
  for (let week = first; week <= current; week += 7) {
    if (alreadyFrozen.has(calendarDate(week))) continue;
    const row = conversionRow(conversion, week, asOf, moscowMidnight(week) < through);
    await trx
      .insertInto('metrics_conversion_weeks')
      .values({ ...row, virality: JSON.stringify(row.virality) })
      .onConflict((conflict) =>
        conflict.columns(['week', 'definition_version']).doUpdateSet({
          ...row,
          virality: JSON.stringify(row.virality)
        })
      )
      .execute();
    const totals = conversion.weeks.get(week);
    if (row.frozen_at && totals) {
      for (const [field, ids] of [
        ['funnel_credit_frozen', totals.funnelCredits],
        ['room_credit_frozen', totals.roomCredits]
      ] as const) {
        if (ids.size)
          await trx
            .updateTable('metrics_strong_links')
            .set({ [field]: true })
            .where('guest_id', 'in', [...ids])
            .execute();
      }
    }
  }
}

export async function scrubConversionDetails(trx: DatabaseTransaction, cutoff: Date) {
  for (const table of [
    'metrics_link_opens',
    'metrics_voice_attempts',
    'metrics_weak_links',
    'metrics_room_creators',
    'metrics_entry_sources',
    'metrics_registration_sources',
    'metrics_guest_sightings'
  ] as const) {
    await trx.deleteFrom(table).where('at', '<', cutoff).execute();
  }
  await trx
    .deleteFrom('metrics_guest_intake_days')
    .where('day', '<', sql<Date>`${calendarDate(moscowDay(cutoff.getTime() + CONVERSION_KEEP_MS))}::date`)
    .execute();
}

export const CONVERSION_KEEP_MS = 90 * DAY_MS;
