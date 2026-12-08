// Every finished stay in a room's voice becomes one voice_sessions row: when
// a peer leaves, and for everyone still in voice when the API stops. The
// migration rolls back cleanly.

import test from 'node:test';
import assert from 'node:assert/strict';
import type http from 'node:http';
import { Pool } from 'pg';

import { createApiRuntime } from '../../../src/app/api-runtime.ts';
import { runMigrations } from '../../../src/lib/migrate.ts';
import type { VoiceSessionSamples } from '../../../src/platform/db/schema.ts';
import { createTestDatabase } from '../../db-harness.ts';
import { defined } from '../../helpers/assert-defined.ts';
import { listeningPort } from '../../helpers/listening-port.ts';
import { rollBackThrough } from '../../migration-steps.ts';
import { joinVoiceRoom, openWs, sendWs } from '../../ws-harness.ts';

const SILENT = { log() {}, info() {}, warn() {}, error() {} };
const skip = !process.env.TEST_DATABASE_URL;

type SessionRow = {
  room_id: string;
  user_id: string | null;
  client_id: string | null;
  guest_id: string | null;
  media_region: string | null;
  joined_at: Date;
  metrics_admitted_at: Date | null;
  metrics_admission_tracked: boolean;
  left_at: Date;
};

function listen(server: http.Server) {
  return new Promise<number>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve(listeningPort(server)));
  });
}

async function waitFor<T>(read: () => Promise<T>, done: (value: T) => boolean, timeoutMs = 5000): Promise<T> {
  const started = Date.now();
  for (;;) {
    const value = await read();
    if (done(value) || Date.now() - started > timeoutMs) return value;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

test('a stay in voice is recorded when the peer leaves and when the API stops', { skip }, async (t) => {
  const { cleanup, databaseUrl } = await createTestDatabase(t);
  const db = new Pool({ connectionString: databaseUrl });
  const runtime = createApiRuntime();
  runtime.services.connect({ databaseUrl, logger: SILENT });
  // The reconnect lease of a dropped socket must not keep the test process alive.
  const server = runtime.createServer({
    realtimeSetTimeout: (callback, ms) => setTimeout(callback, ms).unref()
  });
  t.after(async () => {
    await runtime.closeStores();
    await db.end();
    await cleanup();
  });
  const port = await listen(server);

  const roomId = 'voice-session-room';
  await runtime.services.getRoomStore().createRoom({ roomId, creatorIp: '127.0.0.1', mediaRegion: 'moscow' });
  const { user } = await runtime.services
    .getUserStore()
    .createUser({ login: 'ada', displayName: 'Ада', password: 'lovelace-1843' });
  assert.ok(user);
  const { token } = await runtime.services
    .getUserStore()
    .createSession({ credentialProof: { userId: user.id, passwordHash: user.passwordHash }, now: Date.now() });

  const ada = openWs(port, { cookie: `vr_session=${encodeURIComponent(token)}` });
  const guest = openWs(port);
  await Promise.all([ada.ready, guest.ready]);
  const adaSeat = { roomId, peerId: 'ada-peer', sessionToken: 'a'.repeat(32) };
  const guestSeat = { roomId, peerId: 'guest-peer', sessionToken: 'g'.repeat(32) };
  const beforeJoin = Date.now();
  const adaClientId = 'a1111111-1111-4111-8111-111111111111';
  const guestClientId = 'b2222222-2222-4222-8222-222222222222';
  const guestId = 'c3333333-3333-4333-8333-333333333333';
  await joinVoiceRoom(ada, { ...adaSeat, name: 'Ада', guestId: adaClientId });
  await joinVoiceRoom(guest, { ...guestSeat, name: 'Гость', clientId: guestClientId, guestId });

  const rows = () =>
    db
      .query<SessionRow>(
        'SELECT room_id, user_id, client_id, guest_id, media_region, joined_at, left_at, metrics_admitted_at, metrics_admission_tracked FROM voice_sessions ORDER BY left_at'
      )
      .then((result) => result.rows);
  assert.deepEqual(await rows(), [], 'nothing is written while the stay goes on');

  const polled = { id: 'e2f04f3a-1fcc-4b2b-889c-09e4a9fa6970', kind: 'video', outcome: 'applied' } as const;
  const afterLastPoll = { id: 'e2f04f3a-1fcc-4b2b-889c-09e4a9fa6971', kind: 'screen', outcome: 'failed' } as const;
  sendWs(guest.ws, 'room.voice.report', {
    ...guestSeat,
    rttMs: null,
    jitterBufferMs: null,
    uplink: { packets: 0, lost: 0 },
    transport: null,
    heard: [],
    relief: [polled],
    memory: { totalMb: 1234.5, byType: { GPU: 256 } }
  });
  // Use a raw frame so this test reaches the API even before the client contract is extended.
  guest.ws.send(JSON.stringify({ type: 'room.leave', payload: { ...guestSeat, relief: [polled, afterLastPoll] } }));
  const afterGuestLeft = await waitFor(rows, (found) => found.length === 1);
  assert.equal(afterGuestLeft.length, 1);
  const guestRow = defined(afterGuestLeft[0], 'the guest voice session row');
  assert.equal(guestRow.room_id, roomId);
  assert.equal(guestRow.media_region, 'moscow');
  assert.equal(guestRow.user_id, null, 'a guest has no account');
  assert.equal(guestRow.client_id, guestClientId, 'the explicit installation id wins over the legacy guest id');
  assert.equal(guestRow.guest_id, guestId, 'the feedback guest id retains its own meaning');
  assert.equal(guestRow.metrics_admission_tracked, true);
  assert.ok(guestRow.metrics_admitted_at);
  assert.ok(guestRow.metrics_admitted_at >= guestRow.joined_at);
  assert.ok(guestRow.metrics_admitted_at <= guestRow.left_at);
  assert.ok(guestRow.joined_at.getTime() >= beforeJoin - 1000);
  assert.ok(guestRow.left_at.getTime() >= guestRow.joined_at.getTime());

  const memory = await db.query<
    Pick<VoiceSessionSamples, 'memory_total_mb_sum' | 'memory_total_mb_max' | 'memory_polls' | 'memory_by_type'>
  >('SELECT memory_total_mb_sum, memory_total_mb_max, memory_polls, memory_by_type FROM voice_session_samples');
  assert.deepEqual(memory.rows, [
    {
      memory_total_mb_sum: 1234.5,
      memory_total_mb_max: 1234.5,
      memory_polls: 1,
      memory_by_type: { GPU: { mbSum: 256, mbMax: 256, polls: 1 } }
    }
  ]);

  // Ada is still in voice when the process stops: as on SIGTERM, the sockets
  // and the server close first (her seat waits out its reconnect lease), then
  // the stores, and her stay ends there.
  await Promise.all(
    [ada.ws, guest.ws].map((ws) => {
      const closed = new Promise((resolve) => ws.once('close', resolve));
      ws.close();
      return closed;
    })
  );
  // The app, not just its http.Server: the delivery listener gives its pool client back.
  await server.app.close();
  const beforeStop = Date.now();
  await runtime.closeStores();
  const afterStop = await rows();
  assert.equal(afterStop.length, 2);
  const adaRow = defined(afterStop[1], "Ada's voice session row");
  assert.equal(adaRow.user_id, user.id);
  assert.equal(adaRow.room_id, roomId);
  assert.equal(adaRow.media_region, 'moscow');
  assert.equal(adaRow.client_id, adaClientId, 'older account clients sent their random browser id as guestId');
  assert.equal(adaRow.guest_id, null, 'a signed-in account does not become a guest');
  assert.ok(adaRow.left_at.getTime() >= beforeStop - 1000);
  assert.deepEqual(
    (
      await db.query<{ relief_kind: string; relief_outcome: string }>(
        `SELECT relief_kind, relief_outcome FROM voice_call_events WHERE kind = 'relief' ORDER BY relief_kind`
      )
    ).rows,
    [
      { relief_kind: 'screen', relief_outcome: 'failed' },
      { relief_kind: 'video', relief_outcome: 'applied' }
    ]
  );
});

test('voice_sessions keeps a stay in order and rolls back cleanly', { skip }, async (t) => {
  const { cleanup, databaseUrl, pool } = await createTestDatabase(t);
  t.after(cleanup);
  const exists = async () => {
    const { rows } = await pool.query<{ name: string | null }>(`SELECT to_regclass('public.voice_sessions') AS name`);
    return rows[0]?.name != null;
  };

  await runMigrations({ databaseUrl, logger: SILENT });
  assert.equal(await exists(), true);
  await pool.query(
    `INSERT INTO voice_sessions (room_id, joined_at, left_at) VALUES ('r1', now() - interval '1 hour', now())`
  );
  await assert.rejects(
    pool.query(
      `INSERT INTO voice_sessions (room_id, joined_at, left_at) VALUES ('r1', now(), now() - interval '1 hour')`
    ),
    /voice_sessions_order_check/
  );

  await rollBackThrough(databaseUrl, '20261015120000_create_voice_sessions');
  assert.equal(await exists(), false);

  await runMigrations({ databaseUrl, logger: SILENT });
  assert.equal(await exists(), true);
});
