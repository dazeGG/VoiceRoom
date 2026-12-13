import { createHash } from 'node:crypto';
import type { PromoReward } from '@voiceroom/shared/contracts/promo';
import type { Database } from '../../platform/db/kysely.ts';

function hashCode(code: string): string {
  return createHash('sha256').update(code.trim().toLowerCase()).digest('hex');
}

export async function createPromoCode(
  db: Database,
  input: { code: string; reward: PromoReward; maxRedemptions: number | null; expiresAt: Date | null }
): Promise<string | undefined> {
  const row = await db
    .insertInto('promo_codes')
    .values({
      code_hash: hashCode(input.code),
      reward_kind: input.reward,
      max_redemptions: input.maxRedemptions,
      expires_at: input.expiresAt
    })
    .onConflict((conflict) => conflict.column('code_hash').doNothing())
    .returning('id')
    .executeTakeFirst();
  return row?.id;
}

/** Call inside the same transaction as the reward. The row lock serializes uses of a code. */
export async function recordPromoRedemption(
  db: Database,
  userId: string,
  code: string,
  at: number
): Promise<PromoReward | 'not_found' | 'already_used'> {
  const promo = await db
    .selectFrom('promo_codes')
    .select(['id', 'disabled', 'expires_at', 'max_redemptions', 'redemption_count', 'reward_kind'])
    .where('code_hash', '=', hashCode(code))
    .forUpdate()
    .executeTakeFirst();
  if (!promo || promo.disabled || (promo.expires_at && +promo.expires_at <= at) || promo.reward_kind !== 'all_hats')
    return 'not_found';

  const existing = await db
    .selectFrom('promo_redemptions')
    .select('code_id')
    .where('code_id', '=', promo.id)
    .where('user_id', '=', userId)
    .executeTakeFirst();
  if (existing) return 'already_used';
  if (promo.max_redemptions !== null && promo.redemption_count >= promo.max_redemptions) return 'not_found';

  await db
    .insertInto('promo_redemptions')
    .values({ code_id: promo.id, user_id: userId, redeemed_at: new Date(at) })
    .execute();
  // The maximum is a lifetime budget even if a redeemer later deletes their account.
  await db
    .updateTable('promo_codes')
    .set({ redemption_count: promo.redemption_count + 1 })
    .where('id', '=', promo.id)
    .execute();
  return promo.reward_kind;
}
