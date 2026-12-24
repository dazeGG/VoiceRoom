// A stay in voice from VoiceRoom R is stored as its own client kind and read
// back as one; the app counts as the desktop app in daily activity; and a
// rollback turns its stays into desktop app stays before the older check returns.

import test from 'node:test';
import assert from 'node:assert/strict';

import { createActivityRepository } from '../../../src/domains/account/activity.repository.ts';
import { createAdminRoomsRepository } from '../../../src/domains/admin/admin-rooms.repository.ts';
import { runMigrations } from '../../../src/lib/migrate.ts';
import { createTestDatabase } from '../../db-harness.ts';
import { rollBackThrough } from '../../migration-steps.ts';

const SILENT = { log() {}, info() {}, warn() {}, error() {} };
const skip = !process.env.TEST_DATABASE_URL;

test('voice_sessions accepts desktop_rust, and a rollback stores it as desktop_app', { skip }, async (t) => {
  const { cleanup, databaseUrl, pool } = await createTestDatabase(t);
  t.after(cleanup);
  await runMigrations({ databaseUrl, logger: SILENT });
  await pool.query(`INSERT INTO rooms (id, creator_ip, is_static, name) VALUES ('porch', '', false, 'Крыльцо')`);
  const stay = (client: string) =>
    pool.query(
      `INSERT INTO voice_sessions (room_id, joined_at, left_at, client)
       VALUES ('porch', now() - interval '1 minute', now(), $1)`,
      [client]
    );
  const clients = async () => {
    const { rows } = await pool.query<{ client: string | null }>('SELECT client FROM voice_sessions');
    return rows.map((row) => row.client);
  };

  await stay('desktop_rust');
  await assert.rejects(stay('fridge'), /voice_sessions_client_check/);

  const { stays } = await createAdminRoomsRepository({ pool }).history({ roomId: 'porch' });
  assert.deepEqual(
    stays.map((one) => one.client),
    ['desktop_rust']
  );

  await rollBackThrough(databaseUrl, '20261224090000_allow_desktop_rust_client');
  assert.deepEqual(await clients(), ['desktop_app']);
  await assert.rejects(stay('desktop_rust'), /voice_sessions_client_check/);

  await runMigrations({ databaseUrl, logger: SILENT });
  await stay('desktop_rust');
  assert.deepEqual((await clients()).sort(), ['desktop_app', 'desktop_rust']);
});

test('a day in VoiceRoom R marks the account active in the desktop app', { skip }, async (t) => {
  const { cleanup, databaseUrl, pool } = await createTestDatabase(t);
  t.after(cleanup);
  await runMigrations({ databaseUrl, logger: SILENT });
  await pool.query(`INSERT INTO users (id, login, password_hash) VALUES ('u1', 'ada', 'x')`);

  await createActivityRepository({ pool }).recordActivity([
    { userId: 'u1', day: '2026-12-24', client: 'desktop_rust' }
  ]);
  const { rows } = await pool.query<{ desktop_app: boolean; mobile: boolean; browser: boolean }>(
    `SELECT desktop_app, mobile, browser FROM user_activity_days WHERE user_id = 'u1'`
  );
  assert.deepEqual(rows, [{ desktop_app: true, mobile: false, browser: false }]);
});
