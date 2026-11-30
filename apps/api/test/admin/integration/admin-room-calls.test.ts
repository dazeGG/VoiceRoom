// The admin rooms section's calls over a migrated database: stays in one room
// that overlap (or touch) are one call, a gap starts another; calls come the
// latest end first, a page at a time, of one room or of a span; a call someone
// is still in stays with the live rooms; where people came from is only for
// those who may see it. And over HTTP the calls are staff-only.

import test from 'node:test';
import assert from 'node:assert/strict';
import { Pool } from 'pg';
import { SignedIn } from '@voiceroom/shared/contracts/account';
import { Failure } from '@voiceroom/shared/contracts/http';
import { ROOM_CALLS_PAGE_SIZE, RoomCalls } from '@voiceroom/shared/contracts/admin';
import type { StaffPermission } from '@voiceroom/shared/contracts/staff';
import { createAdminRoomsRepository } from '../../../src/domains/admin/admin-rooms.repository.ts';
import { createAdminRoomsService } from '../../../src/domains/admin/admin-rooms.service.ts';
import { hashPassword } from '../../../src/lib/password.ts';
import type { PresencePeer } from '../../../src/domains/rooms/room-views.ts';
import { runMigrations } from '../../../src/lib/migrate.ts';
import { createTestDatabase } from '../../db-harness.ts';
import { cookieFrom, registerAccount, request, startApiServer } from '../../fakes/server-process.ts';
import { staffCookie } from '../../staff-session.ts';
import { defined } from '../../helpers/assert-defined.ts';

const SILENT = { log() {}, info() {}, warn() {}, error() {} };
const skip = !process.env.TEST_DATABASE_URL;
const ADMIN_ID = '00000000-0000-4000-8000-0000000000ad';
const MINUTE = 60_000;
const BASE = Date.parse('2026-10-20T10:00:00Z');
const at = (minutes: number) => new Date(BASE + minutes * MINUTE).toISOString();

type Queryable = Pick<Pool, 'query'>;

async function stay(
  pool: Queryable,
  roomId: string,
  from: number,
  to: number,
  who: {
    userId?: string;
    guestName?: string;
    ipKey?: string;
    clientId?: string;
    guestId?: string;
    roomKind?: 'main' | 'widget';
    mediaRegion?: 'spb' | 'moscow';
  } = {}
): Promise<string> {
  const { rows } = await pool.query<{ id: string }>(
    `INSERT INTO voice_sessions (room_id, user_id, guest_name, ip_key, location, joined_at, left_at, client_id, guest_id, room_kind, media_region)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING id`,
    [
      roomId,
      who.userId ?? null,
      who.guestName ?? null,
      who.ipKey ?? null,
      who.ipKey ? 'Москва, Россия' : null,
      at(from),
      at(to),
      who.clientId ?? null,
      who.guestId ?? null,
      who.roomKind ?? null,
      who.mediaRegion ?? null
    ]
  );
  return defined(rows[0], 'the stay').id;
}

function serviceOver(
  pool: Pool,
  presence: { id: string; kind?: 'main' | 'widget'; peers: Map<string, PresencePeer> }[] = []
) {
  const permissions: Record<string, readonly StaffPermission[]> = {
    admin: ['rooms.view', 'origin.view'],
    moderator: ['rooms.view']
  };
  return createAdminRoomsService({
    staff: { can: (userId, permission) => Promise.resolve(permissions[userId]?.includes(permission) ?? false) },
    presenceRooms: () => presence,
    repository: () => createAdminRoomsRepository({ pool }),
    describeAddress: () => Promise.resolve({ ipKey: null, location: '' })
  });
}

test('overlapping stays in a room are one call, a gap starts the next', { skip }, async (t) => {
  const { cleanup, databaseUrl, pool } = await createTestDatabase(t);
  t.after(cleanup);
  await runMigrations({ databaseUrl, logger: SILENT });
  await pool.query(`INSERT INTO rooms (id, creator_ip, is_static, name) VALUES ('kitchen', '', true, 'Кухня')`);

  // 10:00–11:30: Петя, then Вася while Петя is in, then Оля the minute Вася leaves.
  const first = await stay(pool, 'kitchen', 0, 60, { guestName: 'Петя', ipKey: 'aaaa' });
  await stay(pool, 'kitchen', 30, 80, { guestName: 'Вася' });
  await stay(pool, 'kitchen', 80, 90, { guestName: 'Оля' });
  // 12:00–12:30, after the voice stood empty; and a room that is gone, in the middle.
  await stay(pool, 'kitchen', 120, 150, { guestName: 'Петя' });
  await stay(pool, 'gone-room', 100, 110, { guestName: 'Кто-то' });

  const service = serviceOver(pool);
  const page = defined(await service.calls('admin', {}), 'the calls');
  assert.deepEqual(
    page.calls.map((call) => [call.roomId, call.roomName, call.startedAt, call.endedAt, call.stays.length]),
    [
      ['kitchen', 'Кухня', BASE + 120 * MINUTE, BASE + 150 * MINUTE, 1],
      ['gone-room', null, BASE + 100 * MINUTE, BASE + 110 * MINUTE, 1],
      ['kitchen', 'Кухня', BASE, BASE + 90 * MINUTE, 3]
    ]
  );
  const morning = defined(page.calls[2], 'the morning call');
  assert.equal(morning.id, first, "a call goes by its first stay's id");
  assert.deepEqual(
    morning.stays.map((one) => one.guestName),
    ['Петя', 'Вася', 'Оля'],
    'in the order people joined'
  );
  assert.equal(morning.stays[0]?.ipKey, 'aaaa');
  assert.equal(page.next, null);
  assert.equal(page.keepDays, 90);

  // A moderator sees who and when, not where from.
  const moderated = defined(await service.calls('moderator', {}), 'the calls for a moderator');
  assert.deepEqual(
    moderated.calls.flatMap((call) => call.stays.map((one) => [one.ipKey, one.location])),
    Array.from({ length: 5 }, () => [null, null])
  );
  assert.equal(await service.calls('someone', {}), null, 'nobody else');

  // One room, and the calls overlapping a span.
  const kitchen = defined(await service.calls('admin', { roomId: 'kitchen' }), 'the kitchen');
  assert.equal(kitchen.calls.length, 2);
  const span = defined(
    await service.calls('admin', { from: String(BASE + 85 * MINUTE), to: String(BASE + 105 * MINUTE) }),
    'the span'
  );
  assert.deepEqual(
    span.calls.map((call) => call.roomId),
    ['gone-room', 'kitchen']
  );
});

test('the calls come a page at a time, none on two pages', { skip }, async (t) => {
  const { cleanup, databaseUrl, pool } = await createTestDatabase(t);
  t.after(cleanup);
  await runMigrations({ databaseUrl, logger: SILENT });
  // Two calls end at the same moment: the cursor tells them apart by id.
  await stay(pool, 'a-room', -20, 0);
  await stay(pool, 'b-room', -10, 0);
  for (let n = 1; n <= ROOM_CALLS_PAGE_SIZE; n += 1) await stay(pool, 'a-room', n * 10, n * 10 + 5);

  const service = serviceOver(pool);
  const first = defined(await service.calls('admin', {}), 'the first page');
  assert.equal(first.calls.length, ROOM_CALLS_PAGE_SIZE);
  assert.ok(first.next);
  const second = defined(await service.calls('admin', { after: first.next }), 'the second page');
  assert.equal(second.calls.length, 2);
  assert.equal(second.next, null);
  const ids = [...first.calls, ...second.calls].map((call) => call.id);
  assert.equal(new Set(ids).size, ROOM_CALLS_PAGE_SIZE + 2);
});

test('a call someone is still in is left to the live rooms', { skip }, async (t) => {
  const { cleanup, databaseUrl, pool } = await createTestDatabase(t);
  t.after(cleanup);
  await runMigrations({ databaseUrl, logger: SILENT });
  await stay(pool, 'kitchen', 0, 30, { guestName: 'Ушёл раньше' });
  await stay(pool, 'kitchen', 60, 70, { guestName: 'Ушёл' });

  // Someone came in at 10:65 and is still there: the 10:60–10:70 call goes on.
  const peers = new Map<string, PresencePeer>([['p-1', { id: 'p-1', joinedAt: BASE + 65 * MINUTE }]]);
  const page = defined(await serviceOver(pool, [{ id: 'kitchen', peers }]).calls('admin', {}), 'the calls');
  assert.deepEqual(
    page.calls.map((call) => call.stays.map((one) => one.guestName)),
    [['Ушёл раньше']]
  );
});

test('over HTTP staff can filter whole calls by the server of their last stay', { skip }, async (t) => {
  const { socketPath, databaseUrl, beforeCleanup } = await startApiServer(t, {
    prefix: 'voice-room-admin-calls-',
    env: { AUTH_RATE_LIMIT: '0', PLATFORM_ADMIN_USER_IDS: ADMIN_ID }
  });
  const pool = new Pool({ connectionString: databaseUrl });
  beforeCleanup(() => pool.end());
  await pool.query(`INSERT INTO users (id, login, display_name, password_hash) VALUES ($1, 'root', 'Root', $2)`, [
    ADMIN_ID,
    await hashPassword('password123')
  ]);
  const signedIn = await request(
    socketPath,
    { method: 'POST', pathname: '/api/auth/login', body: { login: 'root', password: 'password123' } },
    SignedIn
  );
  const admin = await staffCookie(socketPath, cookieFrom(signedIn.setCookie));
  const alice = await registerAccount(socketPath, 'alice');
  const switched = await stay(pool, 'kitchen', 0, 30, { guestName: 'Петя', mediaRegion: 'moscow' });
  await stay(pool, 'kitchen', 5, 10, { guestName: 'Оля', mediaRegion: 'spb' });
  const primary = await stay(pool, 'kitchen', 40, 50, { guestName: 'Ада', mediaRegion: 'spb' });
  const legacy = await stay(pool, 'kitchen', 60, 70, { guestName: 'Вася' });
  // The current room assignment does not rewrite the recorded call.
  await pool.query(`INSERT INTO rooms (id, creator_ip, is_static, media_region) VALUES ('kitchen', '', true, 'spb')`);

  const pathname = '/api/admin/rooms/calls';
  assert.equal((await request(socketPath, { pathname })).status, 401);
  const denied = await request(socketPath, { pathname, cookie: alice }, Failure);
  assert.equal(denied.status, 403);
  assert.equal(denied.body.code, 'platform_admin_required');

  const page = await request(socketPath, { pathname, cookie: admin }, RoomCalls);
  assert.equal(page.status, 200);
  assert.deepEqual(
    page.body.calls.map(({ id, mediaRegion, switched, stays }) => [id, mediaRegion, switched, stays.length]),
    [
      [legacy, null, false, 1],
      [primary, 'spb', false, 1],
      [switched, 'moscow', true, 2]
    ]
  );
  for (const [region, callId] of [
    ['moscow', switched],
    ['spb', primary]
  ]) {
    const filtered = await request(socketPath, { pathname: `${pathname}?region=${region}`, cookie: admin }, RoomCalls);
    assert.deepEqual(
      filtered.body.calls.map((call) => call.id),
      [callId]
    );
    assert.equal(filtered.body.calls[0]?.stays.length, region === 'moscow' ? 2 : 1);
  }
  assert.equal((await request(socketPath, { pathname: `${pathname}?after=yesterday`, cookie: admin })).status, 400);
  assert.equal((await request(socketPath, { pathname: `${pathname}?from=soon`, cookie: admin })).status, 400);
  for (const query of [
    'clientId=browser',
    'clientId=123',
    'ipKey=203.0.113.1',
    'ipKey=abcd',
    'ipKey=0123456789abcdeg',
    'region=unknown'
  ]) {
    assert.equal((await request(socketPath, { pathname: `${pathname}?${query}`, cookie: admin })).status, 400, query);
  }
});

test('origin filters find whole calls, match one stay and preserve legacy guest IDs', { skip }, async (t) => {
  const { cleanup, databaseUrl, pool } = await createTestDatabase(t);
  t.after(cleanup);
  await runMigrations({ databaseUrl, logger: SILENT });
  const clientId = 'a1111111-1111-4111-8111-111111111111';
  const otherClient = 'b2222222-2222-4222-8222-222222222222';
  const legacyClient = 'c3333333-3333-4333-8333-333333333333';
  const firstIp = '0123456789abcdef';
  const secondIp = 'fedcba9876543210';
  await pool.query(`INSERT INTO users (id, login, display_name, password_hash) VALUES ($1, 'calluser', '', 'unused')`, [
    ADMIN_ID
  ]);
  const first = await stay(pool, 'kitchen', 0, 10, { clientId, ipKey: firstIp, userId: ADMIN_ID });
  await stay(pool, 'kitchen', 5, 25, { clientId: otherClient, ipKey: secondIp });
  await stay(pool, 'kitchen', 20, 30, { clientId, ipKey: firstIp });
  const second = await stay(pool, 'kitchen', 40, 50, { clientId, ipKey: secondIp });
  const legacy = await stay(pool, 'legacy', 60, 70, { guestId: legacyClient, ipKey: firstIp });
  const repository = createAdminRoomsRepository({ pool });
  const matching = await repository.calls({ clientId });
  assert.deepEqual(
    matching.calls.map((call) => [call.id, call.stays.length]),
    [
      [second, 1],
      [first, 3]
    ]
  );
  assert.equal(
    matching.calls[1]?.endedAt,
    BASE + 30 * MINUTE,
    'the nonmatching bridge still defines one complete call'
  );
  const combined = await repository.calls({ clientId, ipKey: secondIp });
  assert.deepEqual(
    combined.calls.map((call) => call.id),
    [second],
    'IDs on different stays do not combine'
  );
  assert.deepEqual(
    (await repository.calls({ ipKey: secondIp })).calls.map((call) => call.id),
    [second, first]
  );
  assert.deepEqual(
    (await repository.calls({ clientId: legacyClient })).calls.map((call) => call.id),
    [legacy]
  );
  assert.equal((await repository.calls({ clientId: legacyClient })).calls[0]?.stays[0]?.clientId, legacyClient);
  assert.deepEqual(
    (
      await repository.calls({ clientId, accountId: ADMIN_ID, roomId: 'kitchen', from: BASE, to: BASE + 35 * MINUTE })
    ).calls.map((call) => call.id),
    [first]
  );
  assert.deepEqual((await repository.calls({ clientId: otherClient, roomId: 'absent' })).calls, []);
  const service = serviceOver(pool);
  assert.equal(await service.calls('moderator', { clientId }), null);
  assert.equal(await service.calls('moderator', { ipKey: firstIp }), null);
  assert.equal(await service.calls('moderator', { clientId, ipKey: firstIp }), null);
  const redacted = defined(await service.calls('moderator', {}), 'redacted history');
  assert.ok(
    redacted.calls.every((call) =>
      call.stays.every((one) => one.clientId === null && one.guestId === null && one.ipKey === null)
    )
  );
});

test('filtered calls keep a stable cursor across pages', { skip }, async (t) => {
  const { cleanup, databaseUrl, pool } = await createTestDatabase(t);
  t.after(cleanup);
  await runMigrations({ databaseUrl, logger: SILENT });
  const clientId = 'a1111111-1111-4111-8111-111111111111';
  for (let n = 0; n <= ROOM_CALLS_PAGE_SIZE; n += 1) {
    await stay(pool, 'kitchen', n * 10, n * 10 + 2, { clientId });
    await stay(pool, 'kitchen', n * 10 + 4, n * 10 + 6);
  }
  const service = serviceOver(pool);
  const first = defined(await service.calls('admin', { clientId }), 'first filtered page');
  assert.equal(first.calls.length, ROOM_CALLS_PAGE_SIZE);
  assert.ok(first.next);
  const second = defined(await service.calls('admin', { clientId, after: first.next }), 'second filtered page');
  assert.equal(second.calls.length, 1);
  assert.equal(second.next, null);
  assert.equal(new Set([...first.calls, ...second.calls].map((call) => call.id)).size, ROOM_CALLS_PAGE_SIZE + 1);
});

test('a call carries the kind of its room, and the kind narrows the history to it', { skip }, async (t) => {
  const { cleanup, databaseUrl, pool } = await createTestDatabase(t);
  t.after(cleanup);
  await runMigrations({ databaseUrl, logger: SILENT });
  const widget = await stay(pool, 'P8NZ4T', 0, 20, { guestName: 'Гость', roomKind: 'widget' });
  await stay(pool, 'P8NZ4T', 10, 25, { guestName: 'Ещё гость', roomKind: 'widget' });
  const main = await stay(pool, 'kitchen', 30, 40, { guestName: 'Петя', roomKind: 'main' });
  const old = await stay(pool, 'attic', 50, 60, { guestName: 'Оля' });
  const service = serviceOver(pool);

  const all = defined(await service.calls('admin', {}), 'every call');
  assert.deepEqual(
    all.calls.map((call) => [call.id, call.kind]),
    [
      [old, undefined],
      [main, 'main'],
      [widget, 'widget']
    ]
  );
  assert.equal(
    'kind' in defined(all.calls[0], 'the old call'),
    false,
    'a stay without a kind gives a call without one'
  );

  const widgets = defined(await service.calls('admin', { kind: 'widget' }), 'the widget calls');
  assert.deepEqual(
    widgets.calls.map((call) => [call.id, call.stays.length]),
    [[widget, 2]]
  );
  const mains = defined(await service.calls('admin', { kind: 'main' }), 'the main calls');
  assert.deepEqual(
    mains.calls.map((call) => call.id),
    [main]
  );
});

test('a live room says its kind: the stored one, else the roster’s', { skip }, async (t) => {
  const { cleanup, databaseUrl, pool } = await createTestDatabase(t);
  t.after(cleanup);
  await runMigrations({ databaseUrl, logger: SILENT });
  await pool.query(`INSERT INTO rooms (id, creator_ip, is_static, name) VALUES ('kitchen', '', true, 'Кухня')`);
  const peer = (id: string): PresencePeer => ({ id, joinedAt: Date.now() - MINUTE });
  const service = serviceOver(pool, [
    { id: 'kitchen', peers: new Map([['a', peer('a')]]) },
    { id: 'P8NZ4T', kind: 'widget', peers: new Map([['b', peer('b')]]) }
  ]);
  const live = defined(await service.live('admin'), 'the live rooms');
  assert.deepEqual(live.rooms.map((room) => [room.roomId, room.kind]).sort(), [
    ['P8NZ4T', 'widget'],
    ['kitchen', 'main']
  ]);
});
