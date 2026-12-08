import assert from 'node:assert/strict';
import test from 'node:test';
import { createRoomRealtimeRuntime } from '../../../src/realtime/room-runtime.ts';
import type { PresenceRoom } from '../../../src/realtime/room-presence.ts';
import type { WsConnection } from '../../../src/realtime/registry.ts';
import { fake } from '../../fakes/index.ts';
import { runtimeDeps } from '../../fakes/room-runtime.ts';

const join = { roomId: 'owner-room', peerId: 'test-peer', sessionToken: 's'.repeat(32), name: 'Listener' };

function harness(requireLegacyRoom: (roomId: string) => Promise<void>) {
  const room: PresenceRoom = { id: join.roomId, peers: new Map() };
  const connection = fake<WsConnection>({
    activeVoice: null,
    closed: false,
    pendingVoiceJoin: null,
    previewRoomIds: new Set()
  });
  const runtime = createRoomRealtimeRuntime(
    runtimeDeps({
      presenceRooms: new Map([[room.id, room]]),
      getRoom: async () => room,
      closePeer(_roomId, peerId, generation) {
        if (room.peers.get(peerId)?.transport?.id === generation) room.peers.delete(peerId);
      },
      nativeVoice: { mapping: () => ({ version: 1, companions: [] }), capability: () => undefined, requireLegacyRoom },
      store: {
        async getOrCreatePeerIdentity() {
          return {
            status: 'created',
            identity: {
              avatarColorKey: 'blue',
              createdAt: 0,
              displayName: '',
              id: 'guest-identity',
              lastSeenAt: 0,
              peerId: join.peerId,
              roomId: room.id,
              sessionTokenHash: ''
            }
          };
        },
        normalizeGatePrincipal() {
          return null;
        }
      }
    })
  );
  return { room, connection, runtime };
}

test('a late legacy receiver waits for verified fallback before its media seat is available', async () => {
  const entered = Promise.withResolvers<void>();
  const retirement = Promise.withResolvers<void>();
  const { room, connection, runtime } = harness(async () => {
    entered.resolve();
    await retirement.promise;
  });
  const pending = runtime.joinVoiceRoom(connection, join, null);
  await entered.promise;
  assert.equal(room.peers.get(join.peerId)?.mediaAdmissionPending, true);
  retirement.resolve();
  assert.equal((await pending).ok, true);
  assert.equal(room.peers.get(join.peerId)?.mediaAdmissionPending, false);
});

test('a failed room fallback releases the incompatible seat', async () => {
  const { room, connection, runtime } = harness(async () => {
    throw new Error('retirement unconfirmed');
  });
  assert.deepEqual(await runtime.joinVoiceRoom(connection, join, null), {
    ok: false,
    code: 'room_media_unavailable',
    message: 'Previous transport cleanup is incomplete'
  });
  assert.equal(room.peers.size, 0);
});

test('a current receiver advertises its own generation without requesting a legacy fallback', async () => {
  const { room, connection, runtime } = harness(async () => {
    assert.fail('unexpected fallback');
  });
  assert.equal((await runtime.joinVoiceRoom(connection, { ...join, nativeVoiceOwnerV2: true }, null)).ok, true);
  assert.equal(room.peers.get(join.peerId)?.nativeVoiceOwnerV2, true);
});
