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
export const desktopFrozenThrough = (before: Date | null) => (before ? moscowDay(+before - 1) : -Infinity);

export function desktopGuard(db: Database) {
  return db
    .selectFrom('metrics_desktop_guard')
    .select(['observed_from', 'detail_before'])
    .where('singleton', '=', true)
    .executeTakeFirstOrThrow();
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

async function readLiveDays(trx: DatabaseTransaction, from: number, to: number, asOf: Date) {
  const first = new Date(moscowMidnight(from));
  const end = new Date(moscowMidnight(to + 1));
  const counts = await trx
    .selectFrom('metrics_desktop_facts')
    .select(['kind', 'day'])
    .select((eb) => eb.fn.countAll<number>().as('total'))
    .where('day', '>=', dayParam(from))
    .where('day', '<=', dayParam(to))
    .where('at', '<=', asOf)
    .groupBy(['day', 'kind'])
    .execute();
  const cohorts = await trx
    .selectFrom('metrics_desktop_installations as i')
    .select(moscowDate('i.first_launch_at').as('day'))
    .select((eb) => [
      eb.fn.countAll<number>().as('mature'),
      eb.fn
        .countAll<number>()
        .filterWhere('i.first_activated_at', '>=', eb.ref('i.first_launch_at'))
        .filterWhere('i.first_activated_at', '<', sql<Date>`i.first_launch_at + INTERVAL '720 hours'`)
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
              .whereRef('fact.at', '>=', 'i.first_launch_at')
              .where('fact.at', '<', sql<Date>`i.first_launch_at + INTERVAL '720 hours'`)
              .where('fact.at', '<=', asOf)
          )
        )
        .as('used')
    ])
    .where('i.first_launch_at', '>=', first)
    .where('i.first_launch_at', '<', end)
    .where('i.first_launch_at', '<=', new Date(+asOf - DESKTOP_WINDOW_MS))
    .groupBy(moscowDate('i.first_launch_at'))
    .execute();
  const days = new Map<number, DesktopDay>();
  const getDay = (day: Date) => {
    const key = day.getTime();
    const row = days.get(key) ?? {
      day,
      first_launches: 0,
      launches: 0,
      version_updates: 0,
      mature: 0,
      activated: 0,
      used: 0,
      late_records: 0
    };
    days.set(key, row);
    return row;
  };
  for (const { day, kind, total } of counts) {
    const row = getDay(day);
    if (kind === 'first_launch') row.first_launches = Number(total);
    if (kind === 'launch') row.launches = Number(total);
    if (kind === 'version_update') row.version_updates = Number(total);
  }
  for (const { day, mature, activated, used } of cohorts) {
    const row = getDay(day);
    row.mature = Number(mature);
    row.activated = Number(activated);
    row.used = Number(used);
  }
  return [...days.values()];
}

export async function readDesktopDays(
  trx: DatabaseTransaction,
  from: number,
  to: number,
  asOf: Date,
  before: Date | null
) {
  const frozen = desktopFrozenThrough(before);
  const stored = await trx
    .selectFrom('metrics_desktop_days')
    .select([
      'day',
      'first_launches',
      'launches',
      'version_updates',
      'first_launches as mature',
      'activated',
      'used',
      'late_records'
    ])
    .where('day', '>=', dayParam(from))
    .where('day', '<=', dayParam(to))
    .execute();
  const live = to > frozen ? await readLiveDays(trx, Math.max(from, frozen + 1), to, asOf) : [];
  return [...stored, ...live];
}

export async function prepareDesktopScrub(trx: DatabaseTransaction, asOf: Date) {
  const guard = await desktopGuard(trx);
  const cutoff = new Date(+asOf - DESKTOP_KEEP_MS);
  if (guard.detail_before && guard.detail_before >= cutoff) return;
  const first = Math.max(moscowDay(+guard.observed_from), desktopFrozenThrough(guard.detail_before) + 1);
  const last = desktopFrozenThrough(cutoff);
  if (first <= last) {
    const days = await readLiveDays(trx, first, last, asOf);
    if (days.length) {
      await trx
        .insertInto('metrics_desktop_days')
        .values(days.map(({ mature: _mature, ...day }) => ({ ...day, ...meta, frozen_at: asOf })))
        .onConflict((conflict) => conflict.column('day').doNothing())
        .execute();
    }
  }
  await trx.updateTable('metrics_desktop_guard').set({ detail_before: cutoff }).where('singleton', '=', true).execute();
  await trx.deleteFrom('metrics_desktop_facts').where('at', '<', cutoff).execute();
}
