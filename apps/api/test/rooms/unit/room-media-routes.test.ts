import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import Fastify from 'fastify';
import {
  RoomFailure,
  RoomMediaSettings,
  type RoomMediaProbe,
  type RoomMediaRegion
} from '@voiceroom/shared/contracts/rooms';
import { Value } from 'typebox/value';
import type { ApiContext } from '../../../src/app/context.ts';
import { registerRoomMediaRoutes } from '../../../src/domains/rooms/room-media.routes.ts';
import type { LiveRoom, PresencePeer } from '../../../src/domains/rooms/room-views.ts';
import { createRateLimits } from '../../../src/app/rate-limits.ts';
import { readApiConfig } from '../../../src/app/config.ts';
import { fake, storedUser } from '../../fakes/index.ts';

const url = '/api/rooms/test-room/media-region';
const sessionToken = 't'.repeat(32);
const peerHeaders = { 'x-vr-peer-id': 'test-peer', 'x-vr-session-token': sessionToken };

function fixture(
  t: TestContext,
  options: {
    persistent?: boolean;
    owner?: boolean;
    account?: boolean;
    sessionUser?: string;
    enabled?: boolean;
    online?: boolean;
    clientProbes?: RoomMediaProbe[];
  } = {}
) {
  const {
    persistent = false,
    owner = false,
    account = false,
    enabled = true,
    online = true,
    clientProbes = []
  } = options;
  const app = Fastify();
  t.after(() => app.close());
  const peer: PresencePeer = {
    id: 'test-peer',
    ...(account && { accountUserId: 'owner-id' }),
    sessionToken,
    transport: {
      id: 'transport',
      connection: fake<NonNullable<NonNullable<PresencePeer['transport']>['connection']>>()
    }
  };
  const room: LiveRoom = {
    id: 'test-room',
    name: 'Test',
    isStatic: persistent,
    ownerId: persistent ? 'owner-id' : null,
    kind: 'main',
    createdAt: 0,
    updatedAt: 0,
    peers: new Map([[peer.id, peer]])
  };
  const rooms = new Map([[room.id, room]]);
  const probes: RoomMediaRegion[] = [];
  const announced: Array<number | undefined> = [];
  const retired: Array<{ region: RoomMediaRegion; revision: number }> = [];
  const ctx: ApiContext = {
    logger: app.log,
    clientIp: () => '203.0.113.12',
    hashIp: (ip) => ip,
    resolveSession: async () => {
      const id = options.sessionUser ?? (owner || account ? 'owner-id' : null);
      return id ? { user: storedUser({ id }) } : null;
    }
  };
  registerRoomMediaRoutes(app, ctx, {
    regions: enabled ? ['spb', 'moscow'] : ['spb'],
    defaultRegion: enabled ? 'moscow' : 'spb',
    switchLimit: createRateLimits(readApiConfig({})).roomMediaSwitch,
    getRoom: async (roomId) => rooms.get(roomId) ?? null,
    findRoomBan: async () => null,
    switchRoomMediaRegion: async ({ roomId, region, revision, ownerId }) => {
      const current = rooms.get(roomId);
      if (!current || (current.mediaRevision ?? 0) !== revision || current.ownerId !== ownerId) return null;
      const updated = { ...current, mediaRegion: region, mediaRevision: revision + 1 };
      rooms.set(roomId, updated);
      return updated;
    },
    announceRoomUpdate: (_, updated) => announced.push(updated.mediaRevision),
    probeRegion: async (region) => {
      probes.push(region);
      if (!online) throw new Error('Media node unavailable');
    },
    retireRoom: async (_, previous) => {
      retired.push(previous);
    },
    probes: clientProbes
  });
  const change = (region: RoomMediaRegion, revision: number, headers: Record<string, string> = {}) =>
    app.inject({ method: 'PATCH', url, payload: { region, revision }, headers });
  return { app, change, probes, announced, retired, peer, addRoom: (id: string) => rooms.set(id, { ...room, id }) };
}

test('a connected guest can switch a temporary room but not without the peer proof', async (t) => {
  const { app, change } = fixture(t);
  const before = await app.inject({ method: 'GET', url, headers: peerHeaders });
  const body: unknown = before.json();
  assert.ok(Value.Check(RoomMediaSettings, body));
  assert.equal(body.canSwitch, true);
  const anonymous: unknown = (await app.inject({ method: 'GET', url })).json();
  assert.ok(Value.Check(RoomMediaSettings, anonymous));
  assert.equal(anonymous.canSwitch, false);
  assert.equal((await change('moscow', 0)).statusCode, 403);
  assert.equal((await change('moscow', 0, peerHeaders)).statusCode, 200);
});

test('an account peer whose session has ended cannot switch for that account', async (t) => {
  const { change } = fixture(t, { account: true, sessionUser: '' });
  assert.equal((await change('moscow', 0, peerHeaders)).statusCode, 403);
});

test('the guest rate limit follows the address across rooms', async (t) => {
  const { app, addRoom } = fixture(t);
  for (let index = 0; index < 7; index += 1) {
    const roomId = `guest-room-${index}`;
    addRoom(roomId);
    const response = await app.inject({
      method: 'PATCH',
      url: `/api/rooms/${roomId}/media-region`,
      payload: { region: 'moscow', revision: 0 },
      headers: peerHeaders
    });
    assert.equal(response.statusCode, index < 6 ? 200 : 429);
  }
});

test('an account peer can switch a temporary room and can switch back after the cooldown', async (t) => {
  t.mock.timers.enable({ apis: ['Date'] });
  const { app, change, probes, announced, retired } = fixture(t, { account: true });
  const before = await app.inject({ method: 'GET', url, headers: peerHeaders });
  const body: unknown = before.json();
  assert.ok(Value.Check(RoomMediaSettings, body));
  assert.equal(body.canSwitch, true);
  assert.equal(body.region, 'spb');
  assert.equal(body.revision, 0);
  assert.deepEqual(body.probes, []);
  assert.equal((await change('moscow', 0, peerHeaders)).statusCode, 200);
  assert.equal((await change('spb', 0, peerHeaders)).statusCode, 409);
  const limited = await change('spb', 1, peerHeaders);
  assert.equal(limited.statusCode, 429);
  const failure: unknown = limited.json();
  assert.ok(Value.Check(RoomFailure, failure));
  assert.equal(failure.code, 'room_media_switch_cooldown');
  assert.equal(limited.headers['retry-after'], '30');
  t.mock.timers.tick(30_000);
  assert.equal((await change('spb', 1, peerHeaders)).statusCode, 200);
  assert.deepEqual(probes, ['moscow', 'spb']);
  assert.deepEqual(announced, [1, 2]);
  assert.deepEqual(retired, [
    { region: 'spb', revision: 0 },
    { region: 'moscow', revision: 1 }
  ]);
});

test('the per-user rate limit applies across different rooms', async (t) => {
  const { app, addRoom, probes } = fixture(t, { account: true });
  for (let index = 0; index < 7; index += 1) {
    const roomId = `other-room-${index}`;
    addRoom(roomId);
    const response = await app.inject({
      method: 'PATCH',
      url: `/api/rooms/${roomId}/media-region`,
      payload: { region: 'moscow', revision: 0 },
      headers: peerHeaders
    });
    assert.equal(response.statusCode, index < 6 ? 200 : 429);
    if (index === 6) {
      const failure: unknown = response.json();
      assert.ok(Value.Check(RoomFailure, failure));
      assert.equal(failure.code, 'room_media_switch_cooldown');
    }
  }
  assert.equal(probes.length, 6);
});

test('a temporary-room switch requires the active peer proof and persistent rooms require the owner', async (t) => {
  const temporary = fixture(t, { account: true });
  assert.equal((await temporary.change('moscow', 0)).statusCode, 403);
  temporary.peer.transport = null;
  assert.equal((await temporary.change('moscow', 0, peerHeaders)).statusCode, 403);
  const mismatched = fixture(t, { account: true, sessionUser: 'other-account' });
  assert.equal((await mismatched.change('moscow', 0, peerHeaders)).statusCode, 403);
  const visitor = fixture(t, { persistent: true });
  assert.equal((await visitor.change('moscow', 0, peerHeaders)).statusCode, 403);
  const owner = fixture(t, { persistent: true, owner: true });
  assert.equal((await owner.change('moscow', 0)).statusCode, 200);
});

test('a disabled or unreachable secondary node leaves the existing assignment in place', async (t) => {
  const disabled = fixture(t, { account: true, enabled: false });
  assert.equal((await disabled.change('moscow', 0, peerHeaders)).statusCode, 503);
  assert.deepEqual(disabled.probes, []);
  const unavailable = fixture(t, { account: true, online: false });
  assert.equal((await unavailable.change('moscow', 0, peerHeaders)).statusCode, 503);
  assert.deepEqual(unavailable.announced, []);
  assert.deepEqual(unavailable.retired, []);
  assert.equal((await unavailable.change('spb', 0, peerHeaders)).statusCode, 200);
});
