// Once the server has given this tab its seat, every join the client repeats by
// itself says so: such a join must not take the call from another tab or device.

import { afterEach, expect, test, vi } from 'vitest';
import { buildServerEnvelope } from '@voiceroom/shared/realtime';
import { getAppRealtime } from '@/api/realtime';
import { joinVoiceRoom, leaveVoiceRoom, subscribeRoomVoice } from '@/entities/room/room-realtime';
import { lobbyRoom } from '../../fixtures/answers';
import { installFakeWebSocket, type FakeWebSocket } from '../../fixtures/fake-websocket';

afterEach(() => vi.useRealTimers());

test('only a join that comes back to its seat is marked as a resume', async () => {
  vi.useFakeTimers();
  const sockets = installFakeWebSocket();
  const seat = { roomId: 'abc123', peerId: 'peer-resume', sessionToken: 's'.repeat(32) };
  const stop = subscribeRoomVoice(seat.roomId, () => {});
  const open = async (previous?: FakeWebSocket) => {
    if (previous) {
      previous.serverClose(1006);
      await vi.waitFor(() => expect(sockets.latest()).not.toBe(previous));
    }
    const socket = sockets.latest();
    socket.open();
    socket.receive(buildServerEnvelope('ready', { guest: true }));
    return socket;
  };
  const joins = (socket: FakeWebSocket) =>
    socket.sent.filter(({ type }) => type === 'room.join').map(({ payload }) => payload);

  try {
    getAppRealtime().ensureConnected();
    const first = await open();
    joinVoiceRoom({ ...seat, name: 'Аня' });
    expect(joins(first)).toEqual([expect.not.objectContaining({ resume: true })]);

    // The answer never came, so the repeated join is still the first one.
    const second = await open(first);
    expect(joins(second)).toEqual([expect.not.objectContaining({ resume: true })]);
    second.receive(
      buildServerEnvelope('room.snapshot', {
        roomId: seat.roomId,
        room: lobbyRoom({ roomId: seat.roomId }),
        peers: [],
        recentMessages: [],
        voiceActiveSince: null,
        mode: 'active'
      })
    );

    const third = await open(second);
    expect(joins(third)).toEqual([expect.objectContaining({ ...seat, resume: true })]);

    leaveVoiceRoom(seat);
    joinVoiceRoom({ ...seat, name: 'Аня' });
    expect(joins(third).at(-1)).toEqual(expect.not.objectContaining({ resume: true }));
  } finally {
    leaveVoiceRoom(seat);
    stop();
  }
});
