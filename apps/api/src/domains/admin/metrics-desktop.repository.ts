import { sql } from 'kysely';
import {
  DESKTOP_LIFECYCLE_MAX_DELAY_MS,
  type DesktopLifecycleFact
} from '@voiceroom/shared/contracts/desktop-telemetry';
import type { Database, DatabaseTransaction } from '../../platform/db/kysely.ts';
import { lockKeys, lockXact, tryLockXact } from '../../platform/db/locks.ts';
import { lockDesktopActivationSession, markDesktopActivationClaimed } from '../account/session.repository.ts';
import { calendarDate, moscowDay } from './metrics-calendar.policy.ts';
import { desktopGuard, isDesktopDayFrozen, markLateDesktopFact } from './metrics-desktop-history.repository.ts';

const NEW_INSTALLATIONS_PER_ADDRESS_DAY = 10;
const installationHash = (id: string) => sql<Buffer>`sha256(convert_to(${id}, 'UTF8'))`;

export function writeDesktop(db: Database, run: (trx: DatabaseTransaction) => Promise<void>) {
  return db.transaction().execute(async (trx) => {
    await sql`SET LOCAL statement_timeout = '1500ms'`.execute(trx);
    await sql`SET LOCAL lock_timeout = '1500ms'`.execute(trx);
    if (!(await tryLockXact(trx, lockKeys.metricsHistory))) return false;
    await run(trx);
    return true;
  });
}

async function enrollInstallation(trx: DatabaseTransaction, id: string, addressKey: string, now: Date) {
  const erased = await trx
    .selectFrom('metrics_desktop_erasures')
    .select('installation_hash')
    .where('installation_hash', '=', installationHash(id))
    .executeTakeFirst();
  if (erased) return null;
  const admitted = await trx
    .insertInto('metrics_desktop_intake_days')
    .values({ day: calendarDate(moscowDay(+now)), address_key: addressKey, installations: 1 })
    .onConflict((conflict) =>
      conflict
        .columns(['day', 'address_key'])
        .doUpdateSet((eb) => ({ installations: eb('metrics_desktop_intake_days.installations', '+', 1) }))
        .where('metrics_desktop_intake_days.installations', '<', NEW_INSTALLATIONS_PER_ADDRESS_DAY)
    )
    .returning('installations')
    .executeTakeFirst();
  if (!admitted) return null;
  return trx.insertInto('metrics_desktop_installations').values({ id }).returningAll().executeTakeFirstOrThrow();
}

export async function recordDesktopFact(
  trx: DatabaseTransaction,
  fact: DesktopLifecycleFact,
  at: Date,
  now: Date,
  addressKey: string
) {
  const guard = await desktopGuard(trx);
  if (
    at < guard.observed_from ||
    (guard.detail_before && now < guard.detail_before) ||
    +at < +now - DESKTOP_LIFECYCLE_MAX_DELAY_MS
  )
    return;

  const id = fact.installationId;
  const known = await trx
    .selectFrom('metrics_desktop_installations')
    .selectAll()
    .where('id', '=', id)
    .executeTakeFirst();
  const row = known ?? (await enrollInstallation(trx, id, addressKey, now));
  if (!row || (fact.kind === 'first_launch' && row.first_launch_at)) return;
  const daily = fact.kind === 'daily_use' ? fact : null;
  const inserted = await trx
    .insertInto('metrics_desktop_facts')
    .values({
      installation_id: id,
      fact_id: fact.factId,
      at,
      received_at: now,
      kind: fact.kind,
      version: fact.version,
      platform: fact.platform,
      arch: fact.arch,
      shell_visible: daily?.shellVisible,
      in_call: daily?.inCall,
      trusted_usage: daily?.trustedUsage
    })
    .onConflict((conflict) => conflict.doNothing())
    .returning('fact_id')
    .executeTakeFirst();
  if (!inserted) return;

  const observed = at < now ? at : now;
  if (!guard.capture_started_at || observed < guard.capture_started_at) {
    await trx
      .updateTable('metrics_desktop_guard')
      .set({ capture_started_at: observed })
      .where('singleton', '=', true)
      .execute();
  }
  const isLaunch = fact.kind === 'launch' || fact.kind === 'first_launch';
  await trx
    .updateTable('metrics_desktop_installations')
    .set({
      first_launch_at: fact.kind === 'first_launch' ? observed : row.first_launch_at,
      first_launch_received_at: fact.kind === 'first_launch' ? now : row.first_launch_received_at,
      last_launch_at: isLaunch && (!row.last_launch_at || row.last_launch_at < at) ? at : row.last_launch_at,
      last_version: !row.last_version_at || row.last_version_at < at ? fact.version : row.last_version,
      last_version_at: !row.last_version_at || row.last_version_at < at ? at : row.last_version_at
    })
    .where('id', '=', id)
    .execute();

  const day = moscowDay(+at);
  if (!daily && (await isDesktopDayFrozen(trx, day, guard.detail_before))) await markLateDesktopFact(trx, day, now);
}

export async function recordDesktopActivation(trx: DatabaseTransaction, id: string, sessionHash: string, now: Date) {
  const session = await lockDesktopActivationSession(trx, sessionHash, now);
  if (!session) return 'unauthenticated';
  if (session.claimed) return 'done';
  const row = await trx
    .selectFrom('metrics_desktop_installations')
    .select(['first_launch_received_at', 'first_activated_at'])
    .where('id', '=', id)
    .executeTakeFirst();
  if (row?.first_activated_at) return 'done';
  if (!row?.first_launch_received_at || row.first_launch_received_at > now) {
    const erased = await trx
      .selectFrom('metrics_desktop_erasures')
      .select('installation_hash')
      .where('installation_hash', '=', installationHash(id))
      .executeTakeFirst();
    return erased ? 'done' : 'awaiting_launch';
  }
  await markDesktopActivationClaimed(trx, sessionHash);
  await trx
    .updateTable('metrics_desktop_installations')
    .set({ first_activated_at: session.createdAt })
    .where('id', '=', id)
    .execute();
  await trx
    .insertInto('metrics_desktop_activations')
    .values({ installation_id: id, account_id: session.accountId })
    .execute();
  return 'done';
}

export function eraseDesktopMetrics(db: Database, id: string) {
  return db.transaction().execute(async (trx) => {
    await lockXact(trx, lockKeys.metricsHistory);
    await trx
      .insertInto('metrics_desktop_erasures')
      .values({ installation_hash: installationHash(id) })
      .onConflict((conflict) => conflict.doNothing())
      .execute();
    await sql`SELECT set_config('voiceroom.metrics_erasure', 'on', true)`.execute(trx);
    const result = await trx.deleteFrom('metrics_desktop_installations').where('id', '=', id).executeTakeFirst();
    return { installations: Number(result.numDeletedRows) };
  });
}
