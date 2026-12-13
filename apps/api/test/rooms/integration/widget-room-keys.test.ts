import test from 'node:test';
import assert from 'node:assert/strict';
import { Pool } from 'pg';
import { RoomFailure } from '@voiceroom/shared/contracts/rooms';
import { WidgetRoomCreated } from '@voiceroom/shared/contracts/widget';
import { runMigrations } from '../../../src/lib/migrate.ts';
import { createTestDatabase } from '../../db-harness.ts';
import { request, startApiServer } from '../../fakes/server-process.ts';
import { rollBackThrough } from '../../migration-steps.ts';

const MIGRATION = '20261214120000_add_widget_room_keys';
const SILENT = { log() {}, info() {}, warn() {}, error() {} };
const keyOf = (letter: string) => letter.repeat(32);
const ENABLE_WIDGETS =
  'UPDATE widget_boundary_activation SET widget_boundary_required=true,widget_admission_enabled=true';

test('everyone with one room key meets in one room, and a closed room is opened anew', async (t) => {
  const server = await startApiServer(t, {
    env: {
      WIDGET_ENABLED: 'true',
      MAX_TEMP_ROOMS_PER_IP: '1',
      MAX_KEYED_ROOMS_PER_IP: '2',
      ROOM_CREATE_RATE_LIMIT: '0',
      ROOM_CREATE_POW_DIFFICULTY: '0'
    }
  });
  const pool = new Pool({ connectionString: server.databaseUrl });
  server.beforeCleanup(() => pool.end());
  await pool.query(ENABLE_WIDGETS);
  const open = (body: object) =>
    request(server.socketPath, { method: 'POST', pathname: '/api/widget/rooms', body: { chat: false, ...body } });
  const roomIn = async (body: object) => {
    const response = await request(
      server.socketPath,
      { method: 'POST', pathname: '/api/widget/rooms', body: { chat: false, ...body } },
      WidgetRoomCreated
    );
    return { status: response.status, roomId: response.body.roomId };
  };

  const together = await Promise.all([roomIn({ roomKey: keyOf('a') }), roomIn({ roomKey: keyOf('a') })]);
  assert.equal(together[0].roomId, together[1].roomId);
  const { roomId } = together[0];
  assert.deepEqual(await roomIn({ roomKey: keyOf('a') }), { status: 200, roomId });

  const stored = await pool.query<{ widget_key_hash: string }>('SELECT widget_key_hash FROM rooms WHERE id = $1', [
    roomId
  ]);
  assert.match(stored.rows[0]?.widget_key_hash ?? '', /^[0-9a-f]{64}$/);

  // Keyed rooms and rooms opened by hand are counted apart.
  const other = await roomIn({ roomKey: keyOf('b') });
  assert.equal(other.status, 201);
  assert.notEqual(other.roomId, roomId);
  assert.equal((await roomIn({})).status, 201);
  assert.equal((await open({})).status, 429);
  const refused = await request(
    server.socketPath,
    { method: 'POST', pathname: '/api/widget/rooms', body: { chat: false, roomKey: keyOf('c') } },
    RoomFailure
  );
  assert.equal(refused.status, 429);
  assert.equal(refused.body.code, 'temporary_room_quota');
  assert.deepEqual(await roomIn({ roomKey: keyOf('a') }), { status: 200, roomId });

  // Arriving at a room that is about to expire gives the guest time to join it.
  await pool.query(`UPDATE rooms SET empty_since = now() - interval '14 minutes' WHERE id = $1`, [roomId]);
  await roomIn({ roomKey: keyOf('a') });
  const { rows } = await pool.query<{ fresh: boolean }>(
    `SELECT empty_since > now() - interval '1 minute' AS fresh FROM rooms WHERE id = $1`,
    [roomId]
  );
  assert.equal(rows[0]?.fresh, true);

  await pool.query('UPDATE rooms SET deleted_at = now() WHERE id = $1', [roomId]);
  const reopened = await roomIn({ roomKey: keyOf('a') });
  assert.equal(reopened.status, 201);
  assert.notEqual(reopened.roomId, roomId);

  assert.equal((await open({ roomKey: 'short' })).status, 400);
});

test('opening a new keyed room takes a proof of work, joining an open one does not', async (t) => {
  const server = await startApiServer(t, {
    env: { WIDGET_ENABLED: 'true', ROOM_CREATE_RATE_LIMIT: '0', ROOM_CREATE_POW_DIFFICULTY: '8' }
  });
  const pool = new Pool({ connectionString: server.databaseUrl });
  server.beforeCleanup(() => pool.end());
  await pool.query(ENABLE_WIDGETS);
  const opening = {
    method: 'POST',
    pathname: '/api/widget/rooms',
    body: { chat: false, roomKey: keyOf('a') }
  };
  const refused = await request(server.socketPath, opening, RoomFailure);
  assert.equal(refused.status, 403);
  assert.equal(refused.body.code, 'pow_required');
  await pool.query(
    `INSERT INTO rooms (id, kind, widget_key_hash)
     VALUES ('lesson', 'widget', encode(sha256(convert_to($1, 'UTF8')), 'hex'))`,
    [keyOf('a')]
  );
  const joined = await request(server.socketPath, opening, WidgetRoomCreated);
  assert.equal(joined.status, 200);
  assert.equal(joined.body.roomId, 'lesson');
});

test(
  'the room key column belongs to widget rooms and rolls back',
  { skip: !process.env.TEST_DATABASE_URL },
  async (t) => {
    const { cleanup, databaseUrl, pool } = await createTestDatabase(t);
    t.after(cleanup);
    await pool.query(ENABLE_WIDGETS);
    const hash = 'a'.repeat(64);
    await assert.rejects(
      pool.query(`INSERT INTO rooms (id, widget_key_hash) VALUES ('app', $1)`, [hash]),
      /rooms_widget_key_check/
    );
    await pool.query(`INSERT INTO rooms (id, kind, widget_key_hash) VALUES ('one', 'widget', $1)`, [hash]);
    await assert.rejects(
      pool.query(`INSERT INTO rooms (id, kind, widget_key_hash) VALUES ('two', 'widget', $1)`, [hash]),
      /rooms_live_widget_key_idx/
    );
    await rollBackThrough(databaseUrl, MIGRATION);
    assert.equal((await pool.query(`SELECT id FROM rooms WHERE id = 'one'`)).rowCount, 1);
    await runMigrations({ databaseUrl, logger: SILENT });
    const restored = await pool.query<{ widget_key_hash: string | null }>(`SELECT widget_key_hash FROM rooms`);
    assert.deepEqual(restored.rows, [{ widget_key_hash: null }]);
  }
);
