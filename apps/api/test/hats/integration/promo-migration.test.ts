import assert from 'node:assert/strict';
import test from 'node:test';
import { runMigrations } from '../../../src/lib/migrate.ts';
import { createTestDatabase } from '../../db-harness.ts';
import { rollBackThrough } from '../../migration-steps.ts';

const MIGRATION = '20261210120000_create_promo_codes';
const SILENT = { log() {}, info() {}, warn() {}, error() {} };
const skip = !process.env.TEST_DATABASE_URL;

test('promo tables roll back with redemptions while earned quest hats remain', { skip }, async (t) => {
  const { cleanup, databaseUrl, pool } = await createTestDatabase(t);
  t.after(cleanup);
  const hash = 'a'.repeat(64);
  await pool.query("INSERT INTO users (id, login, password_hash) VALUES ('u1', 'anne', 'x')");
  await pool.query("INSERT INTO promo_codes (code_hash, reward_kind) VALUES ($1, 'all_hats')", [hash]);
  const redeem = () => pool.query("INSERT INTO promo_redemptions (code_id, user_id) SELECT id, 'u1' FROM promo_codes");
  await redeem();
  await assert.rejects(redeem(), /duplicate key/);
  await pool.query("INSERT INTO user_hat_earnings (user_id, hat) VALUES ('u1', 'santa'), ('u1', 'party')");

  await rollBackThrough(databaseUrl, MIGRATION);
  await assert.rejects(pool.query('SELECT 1 FROM promo_redemptions'), /does not exist/);
  await assert.rejects(pool.query('SELECT 1 FROM promo_codes'), /does not exist/);
  assert.deepEqual((await pool.query<{ hat: string }>('SELECT hat FROM user_hat_earnings')).rows, [{ hat: 'party' }]);
  await assert.rejects(pool.query("INSERT INTO user_hat_earnings (user_id, hat) VALUES ('u1', 'knit')"), /check/);

  await runMigrations({ databaseUrl, logger: SILENT });
  assert.equal((await pool.query('SELECT 1 FROM promo_codes')).rowCount, 0);
  assert.equal((await pool.query('SELECT 1 FROM promo_redemptions')).rowCount, 0);
  await pool.query("INSERT INTO user_hat_earnings (user_id, hat) VALUES ('u1', 'knit')");
});
