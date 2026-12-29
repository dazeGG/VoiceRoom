import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_HAT_TIME_ZONE } from '@voiceroom/shared/contracts/hats';
import { forceHatSeason } from '../../../src/domains/hats/hats.policy.ts';
import { createHatsService } from '../../../src/domains/hats/hats.service.ts';
import { startMidnightChecks } from '../../../src/domains/hats/midnight.service.ts';
import { publicPeer } from '../../../src/domains/rooms/room-views.ts';
import type { Database } from '../../../src/platform/db/kysely.ts';
import type { Timer } from '../../../src/platform/types.ts';
import type { WsConnection } from '../../../src/realtime/registry.ts';
import { createRoomRealtimeRuntime } from '../../../src/realtime/room-runtime.ts';
import type { PresenceRoom } from '../../../src/realtime/runtime-types.ts';
import { fake } from '../../fakes/index.ts';
import { runtimeDeps } from '../../fakes/room-runtime.ts';

const BEFORE_MOSCOW = Date.parse('2026-12-31T20:59:00Z');
const MOSCOW = Date.parse('2026-12-31T21:00:00Z');
const BERLIN = Date.parse('2026-12-31T23:00:00Z');

test('held voice seats earn from their local midnight until 08:00', (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: BEFORE_MOSCOW });
  const seats = new Map([
    ['moscow', { accountUserId: 'moscow', hatTimeZone: DEFAULT_HAT_TIME_ZONE }],
    ['moscow-other-device', { accountUserId: 'moscow', hatTimeZone: 'Europe/Moscow' }],
    ['berlin', { accountUserId: 'berlin', hatTimeZone: 'Europe/Berlin' }],
    ['left', { accountUserId: 'left', hatTimeZone: 'Europe/Moscow' }],
    ['invalid-zone', { accountUserId: 'invalid-zone', hatTimeZone: 'Not/AZone' }],
    ['guest', { accountUserId: '', hatTimeZone: 'Europe/Moscow' }]
  ]);
  let grants: [string[], number][] = [];
  const stop = startMidnightChecks({
    now: () => Date.now(),
    setTimeout,
    clearTimeout,
    seats: () => seats.values(),
    grant: (ids, at) => grants.push([[...ids], at])
  });
  t.after(stop);

  t.mock.timers.tick(30_000);
  assert.deepEqual(grants, []);
  seats.delete('left');

  t.mock.timers.tick(30_000);
  assert.deepEqual(grants, [[['moscow', 'invalid-zone'], MOSCOW]]);

  grants = [];
  t.mock.timers.tick(BERLIN - MOSCOW);
  assert.deepEqual(
    grants.find(([ids]) => ids.includes('berlin')),
    [['moscow', 'berlin', 'invalid-zone'], BERLIN]
  );

  // 08:00 in Moscow, 06:00 in Berlin.
  t.mock.timers.tick(MOSCOW + 8 * 3_600_000 - BERLIN);
  assert.deepEqual(grants.at(-1)?.[0], ['berlin']);
  grants = [];
  // Minute by minute: one long tick would show every callback only the final time.
  for (let minute = 0; minute < 24 * 60; minute += 1) t.mock.timers.tick(60_000);
  assert.equal(grants.at(-1)?.[1], BERLIN + 8 * 3_600_000 - 60_000);
});

test('a reconnecting room seat carries its original zone over the replacement socket', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: BEFORE_MOSCOW });
  const room: PresenceRoom = { id: 'room', kind: 'main', peers: new Map() };
  const grants: [string[], number][] = [];
  t.after(
    startMidnightChecks({
      now: () => Date.now(),
      setTimeout,
      clearTimeout,
      seats: () => room.peers.values(),
      grant: (ids, at) => grants.push([[...ids], at])
    })
  );
  const runtime = createRoomRealtimeRuntime(
    runtimeDeps({
      presenceRooms: new Map([[room.id, room]]),
      getRoom: async () => room,
      queueRoomOccupancyTransition: async () => {},
      store: {
        getOrCreatePeerIdentity: async ({ roomId, peerId }) => ({
          status: 'reused',
          identity: {
            id: 'identity',
            roomId,
            peerId,
            displayName: 'Caller',
            avatarColorKey: 'blue',
            createdAt: BEFORE_MOSCOW,
            lastSeenAt: BEFORE_MOSCOW,
            sessionTokenHash: ''
          }
        }),
        normalizeGatePrincipal: () => null
      }
    }),
    undefined,
    undefined,
    { joined() {} }
  );
  const target = { roomId: room.id, peerId: 'peer', sessionToken: 's'.repeat(32), name: 'Caller' };
  const caller = { id: 'caller', displayName: 'Caller' };
  const socket = () => fake<WsConnection>({ activeVoice: null, previewRoomIds: new Set() });
  const first = socket();
  assert.deepEqual(await runtime.joinVoiceRoom(first, { ...target, timeZone: 'Europe/Berlin' }, caller), {
    ok: true,
    reconnecting: false
  });
  t.mock.timers.tick(50_000);
  runtime.cleanupConnection(first);
  t.mock.timers.tick(10_000);
  assert.deepEqual(grants, []);
  const replacement = socket();
  assert.deepEqual(await runtime.joinVoiceRoom(replacement, target, caller), { ok: true, reconnecting: true });

  t.mock.timers.tick(BERLIN - MOSCOW - 10_000);
  runtime.cleanupConnection(replacement);
  t.mock.timers.tick(10_000);
  assert.deepEqual(grants, [], 'nobody is in voice while the seat waits for a reconnect');
  assert.deepEqual(await runtime.joinVoiceRoom(socket(), target, caller), { ok: true, reconnecting: true });
  t.mock.timers.tick(60_000);
  assert.deepEqual(grants, [[['caller'], BERLIN + 60_000]]);
});

test('a friend call joined after an API restart is eligible in the fallback zone', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: BEFORE_MOSCOW });
  const room: PresenceRoom = { id: 'friend-call', kind: 'call', peers: new Map() };
  const presenceRooms = new Map([[room.id, room]]);
  const grants: string[] = [];
  const start = () =>
    startMidnightChecks({
      now: () => Date.now(),
      setTimeout,
      clearTimeout,
      seats: () => room.peers.values(),
      grant: (ids) => grants.push(...ids)
    });
  const startRuntime = () =>
    createRoomRealtimeRuntime(
      runtimeDeps({
        presenceRooms,
        getRoom: async () => room,
        wsRegistry: { findAccountConnections: () => [] },
        store: {
          normalizeGatePrincipal: () => null
        }
      }),
      undefined,
      undefined,
      { joined() {} }
    );
  const join = (runtime: ReturnType<typeof startRuntime>) =>
    runtime.joinCallVoice(
      fake<WsConnection>({ activeVoice: null, previewRoomIds: new Set() }),
      { roomId: room.id, peerId: 'peer', seatToken: 's'.repeat(32) },
      { id: 'caller', displayName: 'Caller' },
      ''
    );

  const stopBeforeRestart = start();
  t.after(stopBeforeRestart);
  assert.deepEqual(await join(startRuntime()), { ok: true, reconnecting: false });
  stopBeforeRestart();
  room.peers.clear();
  t.mock.timers.tick(30_000);
  const stop = start();
  t.after(stop);
  assert.deepEqual(await join(startRuntime()), { ok: true, reconnecting: false });
  assert.deepEqual(grants, []);
  t.mock.timers.tick(30_000);
  assert.deepEqual(grants, ['caller']);
});

test('the first wake is capped and unrefed, and shutdown clears it', (t) => {
  const unref = t.mock.fn((): NodeJS.Timeout => timer);
  const timer = fake<NodeJS.Timeout>({ unref });
  const clearTimeout = t.mock.fn((_timer: Timer) => {});
  const stop = startMidnightChecks({
    now: () => Date.parse('2026-01-01T00:00:00Z'),
    setTimeout: (_callback, delay) => {
      assert.equal(delay, 2 ** 31 - 1);
      return timer;
    },
    clearTimeout,
    seats: () => assert.fail('The roster is idle before the event'),
    grant: () => assert.fail('The event has not started')
  });
  assert.equal(unref.mock.callCount(), 1);
  stop();
  assert.deepEqual(clearTimeout.mock.calls[0]?.arguments, [timer]);
});

test('forced mode checks the next local New Year after 2027', (t) => {
  const midnight = Date.parse('2028-01-01T00:00:00Z');
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: midnight - 60_000 });
  forceHatSeason(true);
  t.after(() => forceHatSeason(false));
  const grant = t.mock.fn((_userIds: ReadonlySet<string>, _at: number) => {});
  t.after(
    startMidnightChecks({
      now: () => Date.now(),
      setTimeout,
      clearTimeout,
      seats: () => [{ accountUserId: 'utc', hatTimeZone: 'UTC' }],
      grant
    })
  );
  t.mock.timers.tick(60_000);
  assert.deepEqual(
    grant.mock.calls.map((call) => call.arguments),
    [[new Set(['utc']), midnight]]
  );
});

test('a failed midnight grant is reported and tried again, a stored one is not', async () => {
  const failure = new Error('database unavailable');
  const reports: unknown[] = [];
  let writes = 0;
  // The second write finds the hat already earned: nothing to insert, nothing to announce.
  const insert = {
    values: () => insert,
    onConflict: () => insert,
    executeTakeFirst: async () => {
      writes += 1;
      if (writes === 1) throw failure;
      return { numInsertedOrUpdatedRows: 0n };
    }
  };
  const hats = createHatsService({
    db: () => fake<Database>({ insertInto: fake<Database['insertInto']>(() => insert) }),
    notify: () => assert.fail('Nothing new was earned'),
    profileChanged: async () => {},
    peopleInCall: () => 1,
    voiceTimeZones: () => [],
    reportFailure: (error) => reports.push(error)
  });
  for (let minute = 0; minute < 3; minute += 1) {
    await hats.voiceAtMidnight(new Set(['caller']), MOSCOW + minute * 60_000);
  }
  assert.deepEqual(reports, [failure]);
  assert.equal(writes, 2);
});

test('a guest keeps their zone on reconnect, and another account on the seat does not inherit it', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: BEFORE_MOSCOW });
  const room: PresenceRoom = { id: 'room', kind: 'main', peers: new Map() };
  const runtime = createRoomRealtimeRuntime(
    runtimeDeps({
      presenceRooms: new Map([[room.id, room]]),
      getRoom: async () => room,
      queueRoomOccupancyTransition: async () => {},
      store: {
        getOrCreatePeerIdentity: async ({ roomId, peerId }) => ({
          status: 'reused',
          identity: {
            id: 'identity',
            roomId,
            peerId,
            displayName: 'Guest',
            avatarColorKey: 'blue',
            createdAt: BEFORE_MOSCOW,
            lastSeenAt: BEFORE_MOSCOW,
            sessionTokenHash: ''
          }
        }),
        normalizeGatePrincipal: () => null
      }
    })
  );
  const target = { roomId: room.id, peerId: 'peer', sessionToken: 's'.repeat(32), name: 'Guest' };
  const socket = () => fake<WsConnection>({ activeVoice: null, previewRoomIds: new Set() });
  const newYearAt = () => {
    const peer = room.peers.get(target.peerId);
    assert.ok(peer);
    return publicPeer(peer, room.id).newYearAt;
  };
  forceHatSeason(true);
  t.after(() => forceHatSeason(false));

  const first = socket();
  await runtime.joinVoiceRoom(first, { ...target, timeZone: 'Asia/Kolkata' }, null);
  assert.equal(newYearAt(), Date.parse('2026-12-31T18:30:00Z'));
  runtime.cleanupConnection(first);
  const second = socket();
  await runtime.joinVoiceRoom(second, target, null);
  assert.equal(newYearAt(), Date.parse('2026-12-31T18:30:00Z'));

  runtime.cleanupConnection(second);
  await runtime.joinVoiceRoom(socket(), target, { id: 'caller', displayName: 'Caller' });
  assert.equal(newYearAt(), undefined);
});
