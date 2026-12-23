// A person holds one voice seat per room: joining from another tab or device
// moves them there, and the tab they left cannot take the call back by itself.

import assert from 'node:assert/strict';
import test from 'node:test';
import type { ClientCommands, ServerFrame } from '@voiceroom/shared/contracts/realtime';
import { createRoomRealtimeRuntime } from '../../../src/realtime/room-runtime.ts';
import type { PresenceRoom } from '../../../src/realtime/room-presence.ts';
import type { WsConnection } from '../../../src/realtime/registry.ts';
import { fake } from '../../fakes/index.ts';
import { runtimeDeps } from '../../fakes/room-runtime.ts';

const ROOM = 'room-a';
const ANYA = { id: 'account-anya', displayName: 'Аня' };
const BORYA = { id: 'account-borya', displayName: 'Боря' };
const BROWSER_1 = '11111111-1111-4111-8111-111111111111';
const BROWSER_2 = '22222222-2222-4222-8222-222222222222';

type Join = ClientCommands['room.join'];

function seat(peerId: string, extra: Partial<Join> = {}): Join {
  return { roomId: ROOM, peerId, sessionToken: peerId.padEnd(32, 't'), name: peerId, ...extra };
}

function connection() {
  return fake<WsConnection>({ activeVoice: null, closed: false, pendingVoiceJoin: null, previewRoomIds: new Set() });
}

interface HarnessOptions {
  maxPeers?: number;
  revoke?: () => Promise<void>;
  /** Held by every join before it reads the room. */
  beforeRoom?: () => Promise<void>;
  removeParticipant?: (peerId: string) => Promise<void>;
}

function harness({
  maxPeers = 16,
  revoke = async () => {},
  beforeRoom = async () => {},
  removeParticipant = async () => {}
}: HarnessOptions = {}) {
  let expireLeases = () => {};
  const room: PresenceRoom = { id: ROOM, peers: new Map() };
  const sent: { to: WsConnection; frame: ServerFrame }[] = [];
  const removed: string[] = [];
  const sizesAfterClose: number[] = [];
  const runtime = createRoomRealtimeRuntime(
    runtimeDeps({
      presenceRooms: new Map([[ROOM, room]]),
      getRoom: async () => {
        await beforeRoom();
        return room;
      },
      setTimeout(callback) {
        const earlier = expireLeases;
        expireLeases = () => {
          earlier();
          callback();
        };
        return 0;
      },
      clearTimeout() {},
      MAX_ROOM_PEERS: maxPeers,
      queueRoomOccupancyTransition: async () => {},
      closePeer(_roomId, peerId, transportId) {
        if (room.peers.get(peerId)?.transport?.id !== transportId) return;
        room.peers.delete(peerId);
        sizesAfterClose.push(room.peers.size);
      },
      async removeLiveKitParticipant(_roomId, peerId) {
        removed.push(peerId);
        await removeParticipant(peerId);
      },
      store: {
        async getOrCreatePeerIdentity({ roomId, peerId }) {
          const identity = {
            avatarColorKey: 'blue',
            createdAt: 0,
            displayName: '',
            id: `identity-${peerId}`,
            lastSeenAt: 0,
            peerId,
            roomId,
            sessionTokenHash: ''
          };
          return { status: 'created' as const, identity };
        },
        async isRoomServerMuted() {
          return false;
        },
        normalizeGatePrincipal() {
          return null;
        },
        async revokeLiveKitGatePeer() {
          await revoke();
          return { status: 'revoked' as const, epoch: 1 };
        }
      },
      wsRegistry: {
        sendToConnection(to, frame) {
          if (to) sent.push({ to, frame });
          return true;
        }
      }
    })
  );
  const seated = () => [...room.peers.keys()];
  const dismissals = (to: WsConnection) =>
    sent.flatMap((entry) => (entry.to === to && entry.frame.type === 'room.left' ? [entry.frame.payload] : []));
  // Lets the lease expiry and the cleanup it starts run to the end.
  const loseSeat = async (to: WsConnection) => {
    runtime.cleanupConnection(to);
    expireLeases();
    await new Promise((resolve) => setImmediate(resolve));
  };
  return { loseSeat, runtime, removed, seated, dismissals, sizesAfterClose };
}

test('an account that joins from another device moves its seat there', async () => {
  const { runtime, removed, seated, dismissals, sizesAfterClose } = harness();
  const laptop = connection();
  const phone = connection();

  assert.equal((await runtime.joinVoiceRoom(laptop, seat('laptop'), ANYA)).ok, true);
  assert.equal((await runtime.joinVoiceRoom(phone, seat('phone'), ANYA)).ok, true);

  assert.deepEqual(seated(), ['phone']);
  assert.deepEqual(dismissals(laptop), [{ roomId: ROOM, peerId: 'laptop', reason: 'replaced' }]);
  assert.deepEqual(dismissals(phone), []);
  assert.equal(laptop.activeVoice, null);
  assert.deepEqual(removed, ['laptop']);
  // The call never looks empty, which would restart its clock and reset its media server.
  assert.deepEqual(sizesAfterClose, [1]);
});

test('a guest is recognised by the browser, and other people keep their seats', async () => {
  const { runtime, seated } = harness();
  await runtime.joinVoiceRoom(connection(), seat('borya'), BORYA);
  await runtime.joinVoiceRoom(connection(), seat('stranger', { guestId: BROWSER_2 }), null);
  await runtime.joinVoiceRoom(connection(), seat('anonymous'), null);
  await runtime.joinVoiceRoom(connection(), seat('tab-1', { guestId: BROWSER_1 }), null);
  await runtime.joinVoiceRoom(connection(), seat('tab-2', { guestId: BROWSER_1 }), null);

  assert.deepEqual(seated(), ['borya', 'stranger', 'anonymous', 'tab-2']);
});

test('two accounts of one browser are two people', async () => {
  const { runtime, seated } = harness();
  await runtime.joinVoiceRoom(connection(), seat('anya', { clientId: BROWSER_1 }), ANYA);
  await runtime.joinVoiceRoom(connection(), seat('borya', { clientId: BROWSER_1 }), BORYA);
  assert.deepEqual(seated(), ['anya', 'borya']);
});

test('the displaced tab takes the call back only when the user asks', async () => {
  const { runtime, seated, dismissals } = harness();
  const laptop = connection();
  const phone = connection();
  await runtime.joinVoiceRoom(laptop, seat('laptop'), ANYA);
  await runtime.joinVoiceRoom(phone, seat('phone'), ANYA);

  assert.deepEqual(await runtime.joinVoiceRoom(laptop, seat('laptop'), ANYA), { ok: false, code: 'superseded_join' });
  assert.deepEqual(seated(), ['phone']);
  assert.equal(dismissals(laptop).length, 2);

  assert.equal((await runtime.joinVoiceRoom(laptop, seat('laptop', { explicit: true }), ANYA)).ok, true);
  assert.deepEqual(seated(), ['laptop']);
  assert.equal(dismissals(phone).length, 1);
});

test('the displaced tab may rejoin by itself once the person has left the other one', async () => {
  const { runtime, seated } = harness();
  const phone = connection();
  await runtime.joinVoiceRoom(connection(), seat('laptop'), ANYA);
  await runtime.joinVoiceRoom(phone, seat('phone'), ANYA);
  await runtime.leaveVoiceRoom(phone);
  assert.deepEqual(seated(), []);

  assert.equal((await runtime.joinVoiceRoom(connection(), seat('laptop'), ANYA)).ok, true);
  assert.deepEqual(seated(), ['laptop']);
});

test('a seat waiting for its lost socket is moved too', async () => {
  const { runtime, seated } = harness();
  const laptop = connection();
  await runtime.joinVoiceRoom(laptop, seat('laptop'), ANYA);
  runtime.cleanupConnection(laptop);
  assert.deepEqual(seated(), ['laptop']);

  assert.equal((await runtime.joinVoiceRoom(connection(), seat('phone'), ANYA)).ok, true);
  assert.deepEqual(seated(), ['phone']);
  assert.equal((await runtime.joinVoiceRoom(connection(), seat('laptop'), ANYA)).ok, false);
});

test('a full room lets a person in the call switch devices', async () => {
  const { runtime, seated } = harness({ maxPeers: 2 });
  await runtime.joinVoiceRoom(connection(), seat('borya'), BORYA);
  await runtime.joinVoiceRoom(connection(), seat('laptop'), ANYA);
  assert.equal((await runtime.joinVoiceRoom(connection(), seat('phone'), ANYA)).ok, true);
  assert.deepEqual(seated(), ['borya', 'phone']);
});

test('tabs that join at the same moment leave one seat', async () => {
  const { runtime, seated, dismissals } = harness();
  const tabs = ['tab-1', 'tab-2', 'tab-3'];
  const laptop = connection();
  await runtime.joinVoiceRoom(laptop, seat('laptop'), ANYA);
  await Promise.all(tabs.map((tab) => runtime.joinVoiceRoom(connection(), seat(tab), ANYA)));
  assert.equal(seated().length, 1);
  assert.equal(dismissals(laptop).length, 1);
});

test('the old seat stays when its credentials cannot be revoked', async () => {
  let failing = true;
  const { runtime, seated } = harness({
    revoke: async () => {
      if (failing) throw new Error('database unavailable');
    }
  });
  await runtime.joinVoiceRoom(connection(), seat('laptop'), ANYA);
  const refused = await runtime.joinVoiceRoom(connection(), seat('phone'), ANYA);
  assert.equal(!refused.ok && refused.code, 'reconnect_finalize_failed');
  assert.deepEqual(seated(), ['laptop']);

  failing = false;
  assert.equal((await runtime.joinVoiceRoom(connection(), seat('phone'), ANYA)).ok, true);
  assert.deepEqual(seated(), ['phone']);
});

test('a duplicated tab, which copies the seat itself, dismisses the original', async () => {
  const { runtime, seated, dismissals } = harness();
  const original = connection();
  const copy = connection();
  await runtime.joinVoiceRoom(original, seat('tab', { guestId: BROWSER_1 }), null);
  await runtime.joinVoiceRoom(copy, seat('tab', { guestId: BROWSER_1 }), null);
  assert.deepEqual(seated(), ['tab']);
  assert.equal(dismissals(original).length, 1);

  // A resync over the same socket is not a second tab.
  await runtime.joinVoiceRoom(copy, seat('tab', { guestId: BROWSER_1 }), null);
  assert.equal(dismissals(copy).length, 0);
});

test('a laptop that wakes after its seat expired does not take the call from the phone', async () => {
  for (const extra of [{}, { resume: true }]) {
    const { runtime, seated, dismissals, loseSeat } = harness();
    const laptop = connection();
    const phone = connection();
    const awake = connection();
    await runtime.joinVoiceRoom(laptop, seat('laptop'), ANYA);
    await loseSeat(laptop);
    assert.deepEqual(seated(), []);
    await runtime.joinVoiceRoom(phone, seat('phone'), ANYA);

    assert.equal((await runtime.joinVoiceRoom(awake, seat('laptop', extra), ANYA)).ok, false);
    assert.deepEqual(seated(), ['phone']);
    assert.equal(dismissals(phone).length, 0);
    assert.equal(dismissals(awake).length, 1);
  }
});

test('a reconnect takes its place back after an API restart, but not from another device', async () => {
  const { runtime, seated } = harness();
  assert.equal((await runtime.joinVoiceRoom(connection(), seat('phone', { resume: true }), ANYA)).ok, true);
  assert.equal((await runtime.joinVoiceRoom(connection(), seat('laptop', { resume: true }), ANYA)).ok, false);
  assert.deepEqual(seated(), ['phone']);
  // A device the user opens now still wins over a seat that only came back.
  assert.equal((await runtime.joinVoiceRoom(connection(), seat('tablet'), ANYA)).ok, true);
  assert.deepEqual(seated(), ['tablet']);
});

test('a slow older join gives way to the device chosen after it', async () => {
  for (const extra of [{}, { explicit: true }, { resume: true }]) {
    const slow = Promise.withResolvers<void>();
    let gate = Promise.resolve();
    const { runtime, seated } = harness({ beforeRoom: () => gate });
    const laptop = connection();
    await runtime.joinVoiceRoom(laptop, seat('laptop'), ANYA);
    gate = slow.promise;
    const resync = runtime.joinVoiceRoom(laptop, seat('laptop', extra), ANYA);
    gate = Promise.resolve();
    assert.equal((await runtime.joinVoiceRoom(connection(), seat('phone'), ANYA)).ok, true);
    slow.resolve();
    assert.equal((await resync).ok, false);
    assert.deepEqual(seated(), ['phone']);
  }
});

test('a tab whose socket drops while it takes the call back still gets it', async () => {
  const revoking = Promise.withResolvers<void>();
  const entered = Promise.withResolvers<void>();
  let hold = false;
  const { runtime, seated } = harness({
    revoke: async () => {
      if (!hold) return;
      entered.resolve();
      await revoking.promise;
    }
  });
  const laptop = connection();
  await runtime.joinVoiceRoom(laptop, seat('laptop'), ANYA);
  await runtime.joinVoiceRoom(connection(), seat('phone'), ANYA);

  hold = true;
  const takingBack = runtime.joinVoiceRoom(laptop, seat('laptop', { explicit: true }), ANYA);
  await entered.promise;
  laptop.closed = true;
  runtime.cleanupConnection(laptop);
  const again = runtime.joinVoiceRoom(connection(), seat('laptop'), ANYA);
  revoking.resolve();
  assert.equal((await takingBack).ok, false);
  assert.equal((await again).ok, true);
  assert.deepEqual(seated(), ['laptop']);
});

test('a leave whose cleanup failed under a join does not lock the person out', async () => {
  const failure = Promise.withResolvers<void>();
  const entered = Promise.withResolvers<void>();
  let calls = 0;
  const { runtime, seated } = harness({
    revoke: async () => {
      calls += 1;
      if (calls > 1) return;
      entered.resolve();
      await failure.promise;
    }
  });
  const laptop = connection();
  await runtime.joinVoiceRoom(laptop, seat('laptop'), ANYA);
  const leaving = assert.rejects(runtime.leaveVoiceRoom(laptop));
  await entered.promise;
  const joining = runtime.joinVoiceRoom(connection(), seat('phone'), ANYA);
  await new Promise((resolve) => setImmediate(resolve));
  failure.reject(new Error('database unavailable'));
  await leaving;
  assert.equal((await joining).ok, true);
  assert.deepEqual(seated(), ['phone']);
});

test('a reconnect that lands during the switch does not beat the new device', async () => {
  const revoking = Promise.withResolvers<void>();
  const entered = Promise.withResolvers<void>();
  const { runtime, seated } = harness({
    revoke: async () => {
      entered.resolve();
      await revoking.promise;
    }
  });
  const laptop = connection();
  await runtime.joinVoiceRoom(laptop, seat('laptop'), ANYA);
  runtime.cleanupConnection(laptop);
  const switching = runtime.joinVoiceRoom(connection(), seat('phone'), ANYA);
  await entered.promise;
  const reconnect = runtime.joinVoiceRoom(connection(), seat('laptop'), ANYA);
  revoking.resolve();
  assert.equal((await switching).ok, true);
  assert.equal((await reconnect).ok, false);
  assert.deepEqual(seated(), ['phone']);
});

test('a seat taken back waits for its old media connection to be removed', async () => {
  const removal = Promise.withResolvers<void>();
  const { runtime, seated } = harness({ removeParticipant: () => removal.promise });
  const laptop = connection();
  await runtime.joinVoiceRoom(laptop, seat('laptop'), ANYA);
  await runtime.joinVoiceRoom(connection(), seat('phone'), ANYA);
  const back = runtime.joinVoiceRoom(laptop, seat('laptop', { explicit: true }), ANYA);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(seated(), ['phone']);
  removal.resolve();
  assert.equal((await back).ok, true);
  assert.deepEqual(seated(), ['laptop']);
});

test('a tab displaced while it reconnects is told so', async () => {
  const slow = Promise.withResolvers<void>();
  let gate = Promise.resolve();
  const { runtime, seated, dismissals } = harness({ beforeRoom: () => gate });
  const before = connection();
  const after = connection();
  await runtime.joinVoiceRoom(before, seat('laptop'), ANYA);
  runtime.cleanupConnection(before);
  gate = slow.promise;
  const reconnect = runtime.joinVoiceRoom(after, seat('laptop', { resume: true }), ANYA);
  gate = Promise.resolve();
  assert.equal((await runtime.joinVoiceRoom(connection(), seat('phone'), ANYA)).ok, true);
  slow.resolve();
  assert.equal((await reconnect).ok, false);
  assert.deepEqual(seated(), ['phone']);
  assert.equal(dismissals(after).length, 1);
});
