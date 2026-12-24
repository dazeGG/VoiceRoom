import assert from 'node:assert/strict';
import test from 'node:test';
import { RoomCreated } from '@voiceroom/shared/contracts/rooms';
import { registerAccount, request, startApiServer } from '../../fakes/server-process.ts';
import { joinVoiceRoom, openWs, sendWs, waitForWsType } from '../../ws-harness.ts';

test('joining from a second device moves the account there for everyone in the room', async (t) => {
  const { socketPath } = await startApiServer(t, { env: { AUTH_RATE_LIMIT: '0' } });
  const cookie = await registerAccount(socketPath, 'two-devices');
  const created = await request(
    socketPath,
    { method: 'POST', pathname: '/api/rooms', cookie, body: { isStatic: true, name: 'Devices' } },
    RoomCreated
  );
  const { roomId } = created.body;
  const observer = openWs(socketPath);
  const laptop = openWs(socketPath, { cookie });
  const phone = openWs(socketPath, { cookie });
  t.after(() => {
    for (const session of [observer, laptop, phone]) session.ws.terminate();
  });
  await Promise.all([observer.ready, laptop.ready, phone.ready]);
  const laptopSeat = { roomId, peerId: 'laptop-peer', sessionToken: 'l'.repeat(32), name: 'Laptop' };

  await joinVoiceRoom(observer, { roomId, peerId: 'observer-peer', sessionToken: 'o'.repeat(32), name: 'Observer' });
  await joinVoiceRoom(laptop, laptopSeat);
  const snapshot = await joinVoiceRoom(phone, {
    roomId,
    peerId: 'phone-peer',
    sessionToken: 'p'.repeat(32),
    name: 'Phone'
  });

  assert.deepEqual(snapshot.payload.peers.map((peer) => peer.id).sort(), ['observer-peer', 'phone-peer']);
  const moved = await waitForWsType(laptop.frames, 'room.left');
  assert.deepEqual(moved.payload, { roomId, peerId: 'laptop-peer', reason: 'replaced' });
  await waitForWsType(observer.frames, 'room.peer.left', ({ payload }) => payload.peerId === 'laptop-peer');

  const sinceMove = laptop.frames.length;
  sendWs(laptop.ws, 'room.join', laptopSeat);
  await waitForWsType(laptop.frames, 'room.left', () => true, 5000, sinceMove);

  sendWs(laptop.ws, 'room.join', { ...laptopSeat, explicit: true });
  await waitForWsType(phone.frames, 'room.left', ({ payload }) => payload.peerId === 'phone-peer');
});
