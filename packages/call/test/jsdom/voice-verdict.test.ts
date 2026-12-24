// The server judges the room's voice from everyone's stats polls and tells each
// peer its own verdict; the room keeps it for the connection pill.

import { beforeEach, expect, test } from 'vitest';
import { state } from '@voiceroom/call/engine/core/room-runtime.store';
import { createInitialRoomState } from '@voiceroom/call/engine/model/room-state';
import { createVoiceEventHandler } from '@voiceroom/call/engine/room/voice-events';
import { getConnectionStatusView } from '@voiceroom/call/engine/ui/status';

const handle = createVoiceEventHandler({
  leaveRoom: () => {},
  showModeration: () => {},
  showElsewhere: () => {},
  showNotFound: () => {}
});
const verdict = (peerId: string, level: 'good' | 'unstable' | 'bad' | null, cause: 'heard_badly' | null) =>
  handle({ type: 'room.voice.quality', payload: { roomId: 'kitchen', peerId, level, cause } });

beforeEach(() => {
  Object.assign(state, createInitialRoomState(), { roomId: 'kitchen', peerId: 'peer-self-1' });
});

test("the room keeps the server's verdict on its own voice, and nothing known clears it", async () => {
  await verdict('peer-self-1', 'bad', 'heard_badly');
  expect(state.voiceQuality).toEqual({ level: 'bad', cause: 'heard_badly' });

  // Another seat's verdict is not ours.
  await verdict('peer-other-1', 'good', null);
  expect(state.voiceQuality).toEqual({ level: 'bad', cause: 'heard_badly' });

  await verdict('peer-self-1', null, null);
  expect(state.voiceQuality).toBeNull();
});

test('a bad verdict with null cause stays degraded without inventing a side', async () => {
  state.voiceConnection = 'connected';
  await verdict('peer-self-1', 'bad', null);
  expect(getConnectionStatusView().stateName).toBe('error');
  expect(getConnectionStatusView().label).toContain('Плохая связь');
  expect(getConnectionStatusView().label).not.toContain('вас плохо слышно');
  expect(getConnectionStatusView().label).not.toContain('собеседников плохо слышно');
});
