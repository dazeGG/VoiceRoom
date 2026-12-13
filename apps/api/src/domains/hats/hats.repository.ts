import { sql } from 'kysely';
import type { HatId } from '@voiceroom/shared/contracts/hats';
import type { Database } from '../../platform/db/kysely.ts';
import { cleanHat } from './hats.policy.ts';

/** What the account chose and earned; null when the account does not exist. */
export async function readHatState(db: Database, userId: string) {
  const user = await db
    .selectFrom('users')
    .select(['hat_worn', 'hat_heart', sql<boolean>`metadata ? 'hatPromoHiddenAt'`.as('promo_hidden')])
    .where('id', '=', userId)
    .executeTakeFirst();
  if (!user) return null;
  const earned = await db
    .selectFrom('user_hat_earnings')
    .select('hat')
    .where('user_id', '=', userId)
    .orderBy('earned_at')
    .execute();
  return {
    worn: cleanHat(user.hat_worn),
    heart: cleanHat(user.hat_heart),
    promoHidden: user.promo_hidden,
    earned: earned.flatMap((row) => cleanHat(row.hat) ?? [])
  };
}

/** Serializes an account's hat changes; the row is the lock. */
export async function lockHatOwner(db: Database, userId: string) {
  return db.selectFrom('users').select('id').where('id', '=', userId).forNoKeyUpdate().executeTakeFirst();
}

export async function saveWornHat(db: Database, userId: string, hat: HatId | null) {
  await db.updateTable('users').set({ hat_worn: hat }).where('id', '=', userId).execute();
}

export async function saveHeartHat(db: Database, userId: string, hat: HatId | null) {
  await db.updateTable('users').set({ hat_heart: hat }).where('id', '=', userId).execute();
}

/** Records an earned hat once; answers whether this call earned it. */
export async function grantHat(db: Database, userId: string, hat: HatId, now: number): Promise<boolean> {
  const result = await db
    .insertInto('user_hat_earnings')
    .values({ user_id: userId, hat, earned_at: new Date(now) })
    .onConflict((conflict) => conflict.columns(['user_id', 'hat']).doNothing())
    .executeTakeFirst();
  return Number(result.numInsertedOrUpdatedRows ?? 0) > 0;
}

/**
 * Whole minutes the account spent in voice rooms in stays that began at or after `since`.
 * Reads the stays the voice history already keeps (a stay is written when it ends);
 * a stay counts to the moment its presence was last confirmed.
 */
export async function voiceMinutesSince(db: Database, userId: string, since: number): Promise<number> {
  const { rows } = await sql<{ seconds: string | null }>`
    SELECT sum(extract(epoch FROM greatest(coalesce(metrics_left_at, left_at) - joined_at, interval '0')))::text AS seconds
    FROM voice_sessions
    WHERE user_id = ${userId} AND joined_at >= ${new Date(since)}
  `.execute(db);
  return Math.floor(Number(rows[0]?.seconds ?? 0) / 60);
}

/** Hides the sidebar card about hats for good; the first time wins. */
export async function hideHatPromo(db: Database, userId: string, now: number) {
  await db
    .updateTable('users')
    .set({
      metadata: sql`CASE
        WHEN metadata ? 'hatPromoHiddenAt' THEN metadata
        ELSE jsonb_set(metadata, '{hatPromoHiddenAt}', to_jsonb(${Math.trunc(now)}::bigint), true)
      END`
    })
    .where('id', '=', userId)
    .execute();
}
