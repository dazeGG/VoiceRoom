import { sql } from 'kysely';
import type { Database, DatabaseTransaction } from '../../platform/db/kysely.ts';
import { CONVERSION_KEEP_MS } from './metrics-conversion-history.repository.ts';
import {
  DAY_MS,
  METRICS_DEFINITION,
  METRICS_TIMEZONE,
  calendarDate,
  moscowDay,
  moscowMidnight
} from './metrics-calendar.policy.ts';

export const DESKTOP_WINDOW_MS = 30 * DAY_MS;
export const DESKTOP_KEEP_MS = CONVERSION_KEEP_MS;
const meta = { definition_version: METRICS_DEFINITION, timezone: METRICS_TIMEZONE };
const moscowDate = (column: string) => sql<Date>`(${sql.ref(column)} AT TIME ZONE 'Europe/Moscow')::date`;
const dayParam = (day: number) => sql<Date>`${calendarDate(day)}::date`;
const frozenThrough = (before: Date | null) => (before ? moscowDay(+before - DESKTOP_WINDOW_MS) - 1 : -Infinity);
const archivedCohortsThrough = (before: Date | null) => (before ? moscowDay(+before - 1) : -Infinity);

export function desktopGuard(db: Database) {
  return db
    .selectFrom('metrics_desktop_guard')
    .select(['observed_from', 'detail_before', 'capture_started_at'])
    .where('singleton', '=', true)
    .executeTakeFirstOrThrow();
}

export async function isDesktopDayFrozen(trx: DatabaseTransaction, day: number, before: Date | null) {
  if (day <= frozenThrough(before)) return true;
  return Boolean(
    await trx
      .selectFrom('metrics_desktop_days')
      .select('day')
      .where('day', '=', dayParam(day))
      .where('frozen_at', 'is not', null)
      .executeTakeFirst()
  );
}

export async function markLateDesktopFact(trx: DatabaseTransaction, day: number, asOf: Date) {
  await trx
    .insertInto('metrics_desktop_days')
    .values({ ...meta, day: dayParam(day), frozen_at: asOf, late_records: 1 })
    .onConflict((conflict) =>
      conflict.column('day').doUpdateSet((eb) => ({ late_records: eb('metrics_desktop_days.late_records', '+', 1) }))
    )
    .execute();
}

type DesktopDay = {
  day: Date;
  first_launches: number;
  launches: number;
  version_updates: number;
  mature: number;
  activated: number;
  used: number;
  late_records: number;
};

function factCounts(trx: DatabaseTransaction) {
  return trx
    .selectFrom('metrics_desktop_facts as fact')
    .leftJoin('metrics_desktop_days as d', 'd.day', 'fact.day')
    .select('fact.day')
    .select((eb) => [
      eb.fn.countAll<number>().filterWhere('fact.kind', '=', 'first_launch').as('first_launches'),
      eb.fn.countAll<number>().filterWhere('fact.kind', '=', 'launch').as('launches'),
      eb.fn.countAll<number>().filterWhere('fact.kind', '=', 'version_update').as('version_updates')
    ])
    .where('d.frozen_at', 'is', null)
    .groupBy('fact.day');
}

const firstLaunch = 'i.first_launch_received_at';
const windowEnd = sql<Date>`i.first_launch_received_at + INTERVAL '720 hours'`;
const cohortDay = moscowDate(firstLaunch);

function cohortCounts(trx: DatabaseTransaction, from: number, to: number, asOf: Date) {
  return trx
    .selectFrom('metrics_desktop_installations as i')
    .leftJoin('metrics_desktop_days as d', (join) => join.on('d.day', '=', cohortDay))
    .select(cohortDay.as('day'))
    .select((eb) => [
      eb.fn.countAll<number>().as('mature'),
      eb.fn
        .countAll<number>()
        .filterWhere('i.first_activated_at', '>=', eb.ref(firstLaunch))
        .filterWhere('i.first_activated_at', '<', windowEnd)
        .filterWhere('i.first_activated_at', '<=', asOf)
        .as('activated'),
      eb.fn
        .countAll<number>()
        .filterWhere(
          eb.exists(
            eb
              .selectFrom('metrics_desktop_facts as fact')
              .select('fact.fact_id')
              .whereRef('fact.installation_id', '=', 'i.id')
              .where('fact.kind', '=', 'daily_use')
              .where((b) =>
                b.or([
                  b('fact.shell_visible', '=', true),
                  b('fact.in_call', '=', true),
                  b('fact.trusted_usage', '=', true)
                ])
              )
              .whereRef('fact.received_at', '>=', firstLaunch)
              .where('fact.received_at', '<', windowEnd)
              .where('fact.received_at', '<=', asOf)
          )
        )
        .as('used')
    ])
    .where('d.frozen_at', 'is', null)
    .$if(Number.isFinite(from), (query) => query.where(firstLaunch, '>=', new Date(moscowMidnight(from))))
    .where(firstLaunch, '<', new Date(moscowMidnight(to + 1)))
    .where(firstLaunch, '<=', new Date(+asOf - DESKTOP_WINDOW_MS))
    .groupBy(cohortDay)
    .execute();
}

export async function readDesktopDays(
  trx: DatabaseTransaction,
  from: number,
  to: number,
  asOf: Date,
  before: Date | null
): Promise<Partial<DesktopDay>[]> {
  const stored = await trx
    .selectFrom('metrics_desktop_days')
    .select(['day', 'first_launches', 'launches', 'version_updates', 'mature', 'activated', 'used', 'late_records'])
    .where('day', '>=', dayParam(from))
    .where('day', '<=', dayParam(to))
    .execute();
  const liveFrom = Math.max(from, frozenThrough(before) + 1);
  const live =
    liveFrom <= to
      ? await factCounts(trx)
          .where('fact.day', '>=', dayParam(liveFrom))
          .where('fact.day', '<=', dayParam(to))
          .where('fact.received_at', '<=', asOf)
          .where('fact.at', '<=', asOf)
          .execute()
      : [];
  const cohortFrom = Math.max(from, archivedCohortsThrough(before) + 1);
  const cohorts = cohortFrom <= to ? await cohortCounts(trx, cohortFrom, to, asOf) : [];
  return [...stored, ...live, ...cohorts];
}

async function archiveFactCounts(
  trx: DatabaseTransaction,
  rows: Pick<DesktopDay, 'day' | 'first_launches' | 'launches' | 'version_updates'>[]
) {
  if (!rows.length) return;
  await trx
    .insertInto('metrics_desktop_days')
    .values(
      rows.map(({ day, first_launches, launches, version_updates }) => ({
        ...meta,
        day,
        first_launches: Number(first_launches),
        launches: Number(launches),
        version_updates: Number(version_updates)
      }))
    )
    .onConflict((conflict) =>
      conflict.column('day').doUpdateSet((eb) => ({
        first_launches: eb('metrics_desktop_days.first_launches', '+', eb.ref('excluded.first_launches')),
        launches: eb('metrics_desktop_days.launches', '+', eb.ref('excluded.launches')),
        version_updates: eb('metrics_desktop_days.version_updates', '+', eb.ref('excluded.version_updates'))
      }))
    )
    .execute();
}

export async function prepareDesktopScrub(trx: DatabaseTransaction, asOf: Date) {
  const guard = await desktopGuard(trx);
  const cutoff = new Date(+asOf - DESKTOP_KEEP_MS);
  if (guard.detail_before && guard.detail_before >= cutoff) return;
  // The entire cohort window has elapsed before its earliest detail can expire.
  // Store its anonymous result before deleting any of the use evidence.
  const first = archivedCohortsThrough(guard.detail_before) + 1;
  const last = archivedCohortsThrough(cutoff);
  if (first <= last) {
    const days = await cohortCounts(trx, first, last, asOf);
    if (days.length) {
      await trx
        .insertInto('metrics_desktop_days')
        .values(
          days.map(({ day, mature, activated, used }) => ({
            ...meta,
            day,
            mature: Number(mature),
            activated: Number(activated),
            used: Number(used)
          }))
        )
        .onConflict((conflict) =>
          conflict.column('day').doUpdateSet((eb) => ({
            mature: eb.ref('excluded.mature'),
            activated: eb.ref('excluded.activated'),
            used: eb.ref('excluded.used')
          }))
        )
        .execute();
    }
  }
  const frozen = frozenThrough(cutoff);
  if (frozen > frozenThrough(guard.detail_before)) {
    await archiveFactCounts(trx, await factCounts(trx).where('fact.day', '<=', dayParam(frozen)).execute());
    await trx
      .updateTable('metrics_desktop_days')
      .set({ frozen_at: asOf })
      .where('frozen_at', 'is', null)
      .where('day', '<=', dayParam(frozen))
      .execute();
  }
  // Keep receipts through the retry window when a client's observed time is ahead.
  await archiveFactCounts(
    trx,
    await factCounts(trx).where('fact.received_at', '<', cutoff).where('fact.at', '<', cutoff).execute()
  );
  await trx.updateTable('metrics_desktop_guard').set({ detail_before: cutoff }).where('singleton', '=', true).execute();
  await trx.deleteFrom('metrics_desktop_facts').where('received_at', '<', cutoff).where('at', '<', cutoff).execute();
  await trx
    .deleteFrom('metrics_desktop_intake_days')
    .where('day', '<', dayParam(moscowDay(+asOf)))
    .execute();
}
