// The hats migration adds two user columns and the earnings table; a rollback
// removes them even when accounts already chose and earned hats.

import test from 'node:test';
import assert from 'node:assert/strict';

import { runMigrations } from '../../../src/lib/migrate.ts';
import { createTestDatabase } from '../../db-harness.ts';
import { rollBackThrough } from '../../migration-steps.ts';

const SILENT = { log() {}, info() {}, warn() {}, error() {} };
const MIGRATION = '20261209100000_add_avatar_hats';
const skip = !process.env.TEST_DATABASE_URL;

test(
  'the hat columns and the earnings table are rejected on unknown hats and roll back with their data',
  { skip },
  async (t) => {
    const { cleanup, databaseUrl, pool } = await createTestDatabase(t);
    t.after(cleanup);
    const schema = async () => {
      const columns = await pool.query<{ column_name: string }>(
        `SELECT column_name FROM information_schema.columns
       WHERE table_name = 'users' AND column_name IN ('hat_worn', 'hat_heart') ORDER BY column_name`
      );
      const table = await pool.query<{ name: string | null }>(`SELECT to_regclass('public.user_hat_earnings') AS name`);
      return { columns: columns.rows.map((row) => row.column_name), table: table.rows[0]?.name != null };
    };

    await runMigrations({ databaseUrl, logger: SILENT });
    await rollBackThrough(databaseUrl, '20261210120000_create_promo_codes');
    assert.deepEqual(await schema(), { columns: ['hat_heart', 'hat_worn'], table: true });

    await pool.query(
      `INSERT INTO users (id, login, password_hash, hat_worn, hat_heart) VALUES ('u1', 'ann', 'x', 'santa', 'party')`
    );
    await pool.query(`INSERT INTO user_hat_earnings (user_id, hat) VALUES ('u1', 'party')`);
    await assert.rejects(pool.query(`UPDATE users SET hat_worn = 'sombrero' WHERE id = 'u1'`), /users_hat_worn_known/);
    await assert.rejects(pool.query(`INSERT INTO user_hat_earnings (user_id, hat) VALUES ('u1', 'santa')`), /check/);
    await assert.rejects(
      pool.query(`INSERT INTO user_hat_earnings (user_id, hat) VALUES ('u1', 'party')`),
      /duplicate key/
    );
    await pool.query(`DELETE FROM users WHERE id = 'u1'`);
    assert.equal((await pool.query(`SELECT 1 FROM user_hat_earnings`)).rowCount, 0, 'earnings go with the account');

    await pool.query(`INSERT INTO users (id, login, password_hash, hat_worn) VALUES ('u2', 'bob', 'x', 'knit')`);
    await pool.query(`INSERT INTO user_hat_earnings (user_id, hat) VALUES ('u2', 'antlers')`);
    await rollBackThrough(databaseUrl, MIGRATION);
    assert.deepEqual(await schema(), { columns: [], table: false });
    assert.equal(
      (await pool.query(`SELECT 1 FROM users WHERE id = 'u2'`)).rowCount,
      1,
      'the account survives a rollback'
    );

    await runMigrations({ databaseUrl, logger: SILENT });
    assert.deepEqual(await schema(), { columns: ['hat_heart', 'hat_worn'], table: true });
  }
);
