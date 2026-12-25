import assert from 'node:assert/strict';
import test from 'node:test';
import { RoomCreated } from '@voiceroom/shared/contracts/rooms';
import { registerAccount, request, startApiServer } from '../../fakes/server-process.ts';
import { countWsType, joinVoiceRoom, openWs, sendWs, waitForClose, waitForWsType } from '../../ws-harness.ts';

test('a client dropped for flooding keeps its voice seat and takes it back after a reconnect', async (t) => {
  const { socketPath } = await startApiServer(t, { env: { AUTH_RATE_LIMIT: '0' } });
  const cookie = await registerAccount(socketPath, 'flooder');
  const created = await request(
    socketPath,
    { method: 'POST', pathname: '/api/rooms', cookie, body: { isStatic: true, name: 'Flood' } },
    RoomCreated
  );
  const { roomId } = created.body;
  const observer = openWs(socketPath);
  const flooder = openWs(socketPath, { cookie });
  t.after(() => {
    for (const session of [observer, flooder]) session.ws.terminate();
  });
  await Promise.all([observer.ready, flooder.ready]);
  const seat = { roomId, peerId: 'flooder-peer', sessionToken: 'f'.repeat(32), name: 'Flooder' };
  await joinVoiceRoom(observer, { roomId, peerId: 'observer-peer', sessionToken: 'o'.repeat(32), name: 'Observer' });
  await joinVoiceRoom(flooder, seat);

  const closeCode = waitForClose(flooder.ws);
  for (let i = 0; i < 1000; i += 1) sendWs(flooder.ws, 'ping', { at: i });
  assert.equal(await closeCode, 1013);

  // Room traffic while the seat has no socket must not evict it.
  sendWs(observer.ws, 'room.peer.update', {
    roomId,
    peerId: 'observer-peer',
    sessionToken: 'o'.repeat(32),
    patch: { muted: true }
  });
  await waitForWsType(observer.frames, 'room.peer.updated', ({ payload }) => payload.peer.id === 'observer-peer');

  const back = openWs(socketPath, { cookie });
  t.after(() => back.ws.terminate());
  await back.ready;
  const snapshot = await joinVoiceRoom(back, { ...seat, resume: true });
  assert.deepEqual(snapshot.payload.peers.map((peer) => peer.id).sort(), ['flooder-peer', 'observer-peer']);
  assert.equal(countWsType(observer.frames, 'room.peer.left'), 0);
});
