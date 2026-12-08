import { sql } from 'kysely';
import { isDesktopAppUserAgent } from '@voiceroom/shared/account-security';
import type { DesktopLifecycleFact } from '@voiceroom/shared/contracts/desktop-telemetry';
import type { Database, DatabaseTransaction } from '../../platform/db/kysely.ts';
import { lockKeys, lockXact, tryLockXact } from '../../platform/db/locks.ts';
import { moscowDay } from './metrics-calendar.policy.ts';
import {
  DESKTOP_KEEP_MS,
  DESKTOP_WINDOW_MS,
  desktopFrozenThrough,
  desktopGuard,
  markLateDesktopFact
} from './metrics-desktop-history.repository.ts';

const ACTIVATION_SESSION_MS = 15 * 60_000;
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

async function installation(trx: DatabaseTransaction, id: string) {
  const erased = await trx
    .selectFrom('metrics_desktop_erasures')
    .select('installation_hash')
    .where('installation_hash', '=', installationHash(id))
    .executeTakeFirst();
  if (erased) return null;
  await trx
    .insertInto('metrics_desktop_installations')
    .values({ id })
    .onConflict((c) => c.doNothing())
    .execute();
  return trx.selectFrom('metrics_desktop_installations').selectAll().where('id', '=', id).executeTakeFirstOrThrow();
}

export async function recordDesktopFact(trx: DatabaseTransaction, fact: DesktopLifecycleFact, at: Date, now: Date) {
  const guard = await desktopGuard(trx);
  if (at < guard.observed_from || (guard.detail_before && at < guard.detail_before) || +at < +now - DESKTOP_KEEP_MS)
    return;

  const id = fact.installationId;
  const row = await installation(trx, id);
  if (!row || (fact.kind === 'first_launch' && row.first_launch_at)) return;
  const daily = fact.kind === 'daily_use' ? fact : null;
  const inserted = await trx
    .insertInto('metrics_desktop_facts')
    .values({
      installation_id: id,
      fact_id: fact.factId,
      at,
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

  const isLaunch = fact.kind === 'launch' || fact.kind === 'first_launch';
  await trx
    .updateTable('metrics_desktop_installations')
    .set({
      first_launch_at: fact.kind === 'first_launch' ? at : row.first_launch_at,
      last_launch_at: isLaunch && (!row.last_launch_at || row.last_launch_at < at) ? at : row.last_launch_at,
      last_version: !row.last_version_at || row.last_version_at < at ? fact.version : row.last_version,
      last_version_at: !row.last_version_at || row.last_version_at < at ? at : row.last_version_at
    })
    .where('id', '=', id)
    .execute();

  const day = moscowDay(+at);
  const frozen = desktopFrozenThrough(guard.detail_before);
  if (day <= frozen) await markLateDesktopFact(trx, day, now);
  const first = row.first_launch_at;
  if (
    daily &&
    (daily.shellVisible || daily.inCall || daily.trustedUsage) &&
    first &&
    at >= first &&
    +at < +first + DESKTOP_WINDOW_MS
  ) {
    const cohort = moscowDay(+first);
    if (cohort !== day && cohort <= frozen) await markLateDesktopFact(trx, cohort, now);
  }
}

export async function recordDesktopActivation(
  trx: DatabaseTransaction,
  id: string,
  accountId: string,
  sessionHash: string,
  now: Date
) {
  // Serialize against soft deletion as well as the activation foreign key's hard deletion.
  const account = await trx
    .selectFrom('users')
    .select('id')
    .where('id', '=', accountId)
    .where('deleted_at', 'is', null)
    .forUpdate()
    .executeTakeFirst();
  if (!account) return false;
  const session = await trx
    .selectFrom('sessions')
    .select(['created_at', 'user_agent'])
    .where('user_id', '=', accountId)
    .where('id', '=', sessionHash)
    .where('expires_at', '>', now)
    .where('created_at', '>=', new Date(+now - ACTIVATION_SESSION_MS))
    .where('created_at', '<=', now)
    .executeTakeFirst();
  if (!session || !isDesktopAppUserAgent(session.user_agent)) return false;
  const guard = await desktopGuard(trx);
  if (session.created_at < guard.observed_from) return false;
  const row = await installation(trx, id);
  if (!row || row.first_activated_at) return true;
  await trx
    .updateTable('metrics_desktop_installations')
    .set({ first_activated_at: session.created_at })
    .where('id', '=', id)
    .execute();
  await trx.insertInto('metrics_desktop_activations').values({ installation_id: id, account_id: accountId }).execute();
  return true;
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
