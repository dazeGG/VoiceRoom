// The person joined the call from another tab or device: this tab leaves the
// voice, says so, and takes the call back only on their click.

import { screen } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { expect, test, vi } from 'vitest';
import RoomElsewhereScreen from '@/features/room/components/RoomElsewhereScreen.vue';
import { state } from '@voiceroom/call/engine/core/room-runtime.store';
import { joinRoom, leaveRoom } from '@voiceroom/call/engine/room/room';
import * as devices from '@voiceroom/call/engine/ui/devices';
import * as livekit from '@voiceroom/call/engine/services/livekit-service';
import { getAppRealtime } from '@/api/realtime';
import { usePageStore } from '@/stores/page.store';
import { roomStatus } from '../fixtures/answers';
import { installFakeWebSocket } from '../fixtures/fake-websocket';
import { stubFetch } from '../fixtures/fetch.ts';
import { installWebCallPortsForTest } from '../helpers/call-ports';
import { renderWithApp } from '../helpers/render.ts';

test('a call moved to another device is left here and comes back on request', async () => {
  const { pinia } = await renderWithApp(RoomElsewhereScreen, { route: '/r/abc123' });
  await installWebCallPortsForTest();
  const sockets = installFakeWebSocket();
  stubFetch({ '/api/rooms/abc123': { body: roomStatus({ roomId: 'abc123' }) } });
  vi.spyOn(livekit, 'connectLiveKitRoom').mockResolvedValue(true);
  vi.spyOn(devices, 'acquireMicrophoneForJoin').mockResolvedValue(null);
  const page = usePageStore(pinia);
  page.screen = 'room';
  const seat = { roomId: 'abc123', peerId: 'peer-here', sessionToken: 's'.repeat(32) };
  Object.assign(state, seat);
  const unsubscribe = getAppRealtime().subscribe(() => {});
  const socket = sockets.latest();
  socket.open();
  const joins = () => socket.sent.filter(({ type }) => type === 'room.join').map(({ payload }) => payload);

  try {
    await joinRoom();
    expect(state.joined).toBe(true);
    expect(joins()).toEqual([expect.not.objectContaining({ explicit: true })]);

    socket.receive({ type: 'room.left', payload: { roomId: 'abc123', peerId: 'someone', reason: 'replaced' } });
    socket.receive({ type: 'room.left', payload: { roomId: 'abc123', peerId: seat.peerId, reason: 'left-room' } });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(page.screen).toBe('room');

    socket.receive({ type: 'room.left', payload: { roomId: 'abc123', peerId: seat.peerId, reason: 'replaced' } });
    await vi.waitFor(() => expect(page.screen).toBe('elsewhere'));
    expect(state.joined).toBe(false);
    expect(await screen.findByRole('heading', { name: 'Звонок открыт в другом месте' })).toBeTruthy();

    await userEvent.click(screen.getByRole('button', { name: 'Продолжить здесь' }));
    await vi.waitFor(() => expect(state.joined).toBe(true));
    expect(page.screen).toBe('room');
    expect(joins().at(-1)).toEqual(expect.objectContaining({ ...seat, explicit: true }));
  } finally {
    leaveRoom();
    unsubscribe();
    vi.restoreAllMocks();
  }
});
