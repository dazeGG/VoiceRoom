import assert from 'node:assert/strict';
import test from 'node:test';
import { runMigrations } from '../../../src/lib/migrate.ts';
import { createTestDatabase } from '../../db-harness.ts';
import { rollBackThrough } from '../../migration-steps.ts';

const migration = '20261228130000_create_r_testers';
const logger = { log() {}, info() {}, warn() {}, error() {} };

test('backfill uses both sources, deduplicates testers and rolls back membership and action kinds', async (t) => {
  const { databaseUrl, pool } = await createTestDatabase(t);
  await rollBackThrough(databaseUrl, migration);
  await pool.query(`
    INSERT INTO users (id, login, password_hash) VALUES
      ('both', 'both', 'x'), ('session', 'session', 'x'), ('voice', 'voice', 'x'), ('browser', 'browser', 'x');
    INSERT INTO rooms (id, creator_ip, is_static, name) VALUES ('porch', '', false, 'Porch');
    INSERT INTO voice_sessions (room_id, user_id, joined_at, left_at, client) VALUES
      ('porch', 'both', now(), now(), 'desktop_rust'), ('porch', 'voice', now(), now(), 'desktop_rust');
    INSERT INTO sessions (id, user_id, expires_at, user_agent) VALUES
      ('one', 'both', now(), 'VoiceRoomRust/0.10.0'), ('two', 'session', now(), 'voiceroomrust/0.10.0'),
      ('three', 'browser', now(), 'Firefox');
  `);

  await runMigrations({ databaseUrl, logger });
  assert.deepEqual(
    (
      await pool.query<{ user_id: string; accepted_by: string | null }>(
        'SELECT user_id, accepted_by FROM r_testers ORDER BY user_id'
      )
    ).rows,
    [
      { user_id: 'both', accepted_by: null },
      { user_id: 'session', accepted_by: null },
      { user_id: 'voice', accepted_by: null }
    ]
  );
  assert.equal((await pool.query("SELECT id FROM users WHERE metadata ? 'rClientUsed'")).rowCount, 3);
  await pool.query("UPDATE r_testers SET accepted_by = 'browser' WHERE user_id = 'voice'");
  await pool.query("DELETE FROM users WHERE id IN ('both', 'browser')");
  assert.deepEqual(
    (
      await pool.query<{ user_id: string; accepted_by: string | null }>(
        'SELECT user_id, accepted_by FROM r_testers ORDER BY user_id'
      )
    ).rows,
    [
      { user_id: 'session', accepted_by: null },
      { user_id: 'voice', accepted_by: null }
    ]
  );
  await pool.query(
    "INSERT INTO admin_actions (admin_user_id, target_user_id, action) VALUES ('voice', 'session', 'r_tester_accept')"
  );
  await rollBackThrough(databaseUrl, migration);
  assert.deepEqual(
    (await pool.query<{ table_name: string | null }>("SELECT to_regclass('r_testers') AS table_name")).rows,
    [{ table_name: null }]
  );
  assert.equal((await pool.query("SELECT 1 FROM admin_actions WHERE action = 'r_tester_accept'")).rowCount, 0);
  assert.equal((await pool.query("SELECT id FROM users WHERE metadata ? 'rClientUsed'")).rowCount, 0);
  await assert.rejects(
    pool.query(
      "INSERT INTO admin_actions (admin_user_id, target_user_id, action) VALUES ('voice', 'session', 'r_tester_remove')"
    ),
    /admin_actions_action_check/
  );
});
