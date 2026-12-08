import { sql } from 'kysely';
import { ENTRY_SOURCES, type EntrySource } from '@voiceroom/shared/contracts/metrics';
import type { DatabaseTransaction } from '../../platform/db/kysely.ts';
import { personKey } from './metrics-activity.policy.ts';
import {
  calendarDate,
  calendarDay,
  DAY_MS,
  metricsCoverage,
  METRICS_TIMEZONE,
  moscowDay,
  moscowMidnight,
  moscowWeek
} from './metrics-calendar.policy.ts';
import { conversionTotals, conversionWeeks, ENTRY_WINDOW_MS } from './metrics-conversion.policy.ts';

const DEFINITION_VERSION = 1;

/** Runs under the history advisory lock before either scrub can remove inputs. */
export async function materializeConversion(trx: DatabaseTransaction, cutoff: Date, asOf: Date) {
  const [coverage, frozen, opens, attempts, stays, creators, links, registrations] = await Promise.all([
    trx
      .selectFrom('metrics_conversion_coverage')
      .selectAll()
      .select(sql<string>`to_char(week, 'YYYY-MM-DD')`.as('date'))
      .where('first_at', '<=', asOf)
      .execute(),
    trx
      .selectFrom('metrics_conversion_weeks')
      .select(sql<string>`to_char(week, 'YYYY-MM-DD')`.as('date'))
      .where('definition_version', '=', DEFINITION_VERSION)
      .where('frozen_at', 'is not', null)
      .execute(),
    trx.selectFrom('metrics_link_opens').selectAll().where('at', '<=', asOf).execute(),
    trx.selectFrom('metrics_voice_attempts').selectAll().where('at', '<=', asOf).orderBy('at').execute(),
    trx
      .selectFrom('voice_sessions')
      .select(['room_id', 'guest_id', 'user_id', 'metrics_admitted_at', 'joined_at', 'left_at'])
      .where('metrics_admitted_at', 'is not', null)
      .where('room_id', 'is not', null)
      .where('left_at', '<=', asOf)
      .orderBy('metrics_admitted_at')
      .execute(),
    trx.selectFrom('metrics_room_creators').selectAll().where('at', '<=', asOf).execute(),
    trx.selectFrom('metrics_strong_links').selectAll().where('at', '<=', asOf).execute(),
    trx.selectFrom('metrics_registration_sources').selectAll().where('at', '<=', asOf).execute()
  ]);
  const alreadyFrozen = new Set(frozen.map((row) => row.date));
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
                left: row.left_at.getTime()
              }
            ]
          : [];
      }),
      creators: creators.map((row) => ({
        person: row.person_id ? personKey(row.namespace === 'guest' ? 'guest' : 'account', row.person_id) : null,
        room: row.room_id,
        at: row.at.getTime()
      })),
      strong: links.map((row) => ({ guest: row.guest_id, account: row.account_id, at: row.at.getTime() })),
      registrations: registrations.map((row) => ({
        account: row.account_id,
        at: row.at.getTime(),
        source: ENTRY_SOURCES.find((source): source is EntrySource => source === row.source) ?? 'unknown'
      }))
    },
    asOf.getTime()
  );

  const now = asOf.getTime();
  const through = Math.max(
    cutoff.getTime() + ENTRY_WINDOW_MS,
    ...stays.filter((row) => row.joined_at < cutoff).map((row) => row.left_at.getTime())
  );
  const observedFrom = Math.min(
    ...coverage.map((row) => row.first_at.getTime()),
    ...creators.map((row) => row.at.getTime()),
    ...registrations.map((row) => row.at.getTime())
  );
  const first = moscowWeek(moscowDay(observedFrom));
  const current = moscowWeek(moscowDay(now));
  for (let week = first; week <= current; week += 7) {
    const date = calendarDate(week);
    if (alreadyFrozen.has(date)) continue;
    const start = moscowMidnight(week);
    const end = moscowMidnight(week + 7);
    const matureAt = end + ENTRY_WINDOW_MS;
    const frozenAt = start < through && matureAt <= now ? asOf : null;
    const captured = rowsByWeek.get(week);
    const row = {
      week: date,
      definition_version: DEFINITION_VERSION,
      timezone: METRICS_TIMEZONE,
      as_of: asOf,
      mature_at: new Date(matureAt),
      frozen_at: frozenAt,
      coverage: {
        ...metricsCoverage(start, end, observedFrom, now),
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
      ...conversionTotals(weeks.get(week))
    };
    await trx
      .insertInto('metrics_conversion_weeks')
      .values(row)
      .onConflict((conflict) => conflict.columns(['week', 'definition_version']).doUpdateSet(row))
      .execute();
  }
}

export async function scrubConversionDetails(trx: DatabaseTransaction, cutoff: Date) {
  await sql`SET LOCAL voiceroom.metrics_conversion_scrub = 'on'`.execute(trx);
  for (const table of [
    'metrics_link_opens',
    'metrics_voice_attempts',
    'metrics_weak_links',
    'metrics_room_creators',
    'metrics_entry_sources',
    'metrics_registration_sources'
  ] as const) {
    await trx.deleteFrom(table).where('at', '<', cutoff).execute();
  }
}

export const CONVERSION_KEEP_MS = 90 * DAY_MS;
