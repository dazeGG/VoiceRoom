import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import Fastify from 'fastify';
import { RoomMediaSettings, type RoomMediaProbe, type RoomMediaRegion } from '@voiceroom/shared/contracts/rooms';
import { Value } from 'typebox/value';
import type { ApiContext } from '../../../src/app/context.ts';
import { registerRoomMediaRoutes } from '../../../src/domains/rooms/room-media.routes.ts';
import type { LiveRoom, PresencePeer } from '../../../src/domains/rooms/room-views.ts';
import { fake, storedUser } from '../../fakes/index.ts';

const url = '/api/rooms/test-room/media-region';
const sessionToken = 't'.repeat(32);
const peerHeaders = { 'x-vr-peer-id': 'test-peer', 'x-vr-session-token': sessionToken };

function fixture(
  t: TestContext,
  options: {
    persistent?: boolean;
    owner?: boolean;
    enabled?: boolean;
    online?: boolean;
    clientProbes?: RoomMediaProbe[];
  } = {}
) {
  const { persistent = false, owner = false, enabled = true, online = true, clientProbes = [] } = options;
  const app = Fastify();
  t.after(() => app.close());
  const peer: PresencePeer = {
    id: 'test-peer',
    sessionToken,
    transport: {
      id: 'transport',
      connection: fake<NonNullable<NonNullable<PresencePeer['transport']>['connection']>>()
    }
  };
  let room: LiveRoom = {
    id: 'test-room',
    name: 'Test',
    isStatic: persistent,
    ownerId: persistent ? 'owner-id' : null,
    kind: 'main',
    createdAt: 0,
    updatedAt: 0,
    peers: new Map([[peer.id, peer]])
  };
  const probes: RoomMediaRegion[] = [];
  const announced: Array<number | undefined> = [];
  const retired: Array<{ region: RoomMediaRegion; revision: number }> = [];
  const ctx: ApiContext = {
    logger: app.log,
    clientIp: () => '203.0.113.12',
    hashIp: (ip) => ip,
    resolveSession: async () => (owner ? { user: storedUser({ id: 'owner-id' }) } : null)
  };
  registerRoomMediaRoutes(app, ctx, {
    regions: enabled ? ['spb', 'moscow'] : ['spb'],
    getRoom: async (roomId) => (room.id === roomId ? room : null),
    findRoomBan: async () => null,
    switchRoomMediaRegion: async ({ region, revision, ownerId }) => {
      if ((room.mediaRevision ?? 0) !== revision || room.ownerId !== ownerId) return null;
      room = { ...room, mediaRegion: region, mediaRevision: revision + 1 };
      return room;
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
  return { app, change, probes, announced, retired, peer };
}

test('a connected guest switches a temporary room in both directions and retires the previous generation', async (t) => {
  const { app, change, probes, announced, retired } = fixture(t);
  const before = await app.inject({ method: 'GET', url, headers: peerHeaders });
  const body: unknown = before.json();
  assert.ok(Value.Check(RoomMediaSettings, body));
  assert.equal(body.canSwitch, true);
  assert.equal(body.region, 'spb');
  assert.equal(body.revision, 0);
  assert.deepEqual(body.probes, []);
  assert.equal((await change('moscow', 0, peerHeaders)).statusCode, 200);
  assert.equal((await change('spb', 0, peerHeaders)).statusCode, 409);
  assert.equal((await change('spb', 1, peerHeaders)).statusCode, 200);
  assert.deepEqual(probes, ['moscow', 'spb']);
  assert.deepEqual(announced, [1, 2]);
  assert.deepEqual(retired, [
    { region: 'spb', revision: 0 },
    { region: 'moscow', revision: 1 }
  ]);
});

test('a temporary-room switch requires the active peer proof and persistent rooms require the owner', async (t) => {
  const temporary = fixture(t);
  assert.equal((await temporary.change('moscow', 0)).statusCode, 403);
  temporary.peer.transport = null;
  assert.equal((await temporary.change('moscow', 0, peerHeaders)).statusCode, 403);
  const visitor = fixture(t, { persistent: true });
  assert.equal((await visitor.change('moscow', 0, peerHeaders)).statusCode, 403);
  const owner = fixture(t, { persistent: true, owner: true });
  assert.equal((await owner.change('moscow', 0)).statusCode, 200);
});

test('a disabled or unreachable secondary node leaves the existing assignment in place', async (t) => {
  const disabled = fixture(t, { enabled: false });
  assert.equal((await disabled.change('moscow', 0, peerHeaders)).statusCode, 503);
  assert.deepEqual(disabled.probes, []);
  const unavailable = fixture(t, { online: false });
  assert.equal((await unavailable.change('moscow', 0, peerHeaders)).statusCode, 503);
  assert.deepEqual(unavailable.announced, []);
  assert.deepEqual(unavailable.retired, []);
  assert.equal((await unavailable.change('spb', 0, peerHeaders)).statusCode, 200);
});
