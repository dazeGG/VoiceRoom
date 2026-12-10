import { parseArgs } from 'node:util';
import { Value } from 'typebox/value';
import { PromoReward, RedeemPromoBody } from '@voiceroom/shared/contracts/promo';
import { readDatabaseConfig } from '../app/config.ts';
import { createPromoCode } from '../domains/hats/promo.repository.ts';
import { kyselyOn } from '../platform/db/kysely.ts';
import { createDbPool } from '../platform/db/pool.ts';

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      code: { type: 'string' },
      reward: { type: 'string' },
      max: { type: 'string' },
      expires: { type: 'string' }
    }
  });
  const input = { code: values.code?.trim() };
  const reward = values.reward;
  const maxRedemptions = values.max === undefined ? null : Number(values.max);
  const expiresAt = values.expires === undefined ? null : new Date(values.expires);
  if (
    !Value.Check(RedeemPromoBody, input) ||
    !Value.Check(PromoReward, reward) ||
    (maxRedemptions !== null &&
      (!Number.isInteger(maxRedemptions) || maxRedemptions < 1 || maxRedemptions > 2_147_483_647)) ||
    (expiresAt &&
      (!values.expires?.match(/^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:\d{2})$/) || !Number.isFinite(+expiresAt)))
  ) {
    console.error('Usage: promo:create -- --code <CODE> --reward all_hats [--max N] [--expires ISO]');
    process.exitCode = 1;
    return;
  }

  const pool = createDbPool({ databaseUrl: readDatabaseConfig().url, max: 1 });
  try {
    const id = await createPromoCode(kyselyOn(pool), { ...input, reward, maxRedemptions, expiresAt });
    if (id) console.log(`Created promo code ${id}`);
    else {
      console.error('A promo code with this value already exists');
      process.exitCode = 1;
    }
  } finally {
    await pool.end();
  }
}

main().catch(() => {
  console.error('Could not create the promo code');
  process.exitCode = 1;
});
