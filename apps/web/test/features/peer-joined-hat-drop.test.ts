// A hat drops on the tile of someone who joins while I am in the call; people already
// there when I arrive (the snapshot) keep their hats still.

import { createPinia, setActivePinia } from 'pinia';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { state } from '@voiceroom/call/engine/core/room-runtime.store';
import { createInitialRoomState } from '@voiceroom/call/engine/model/room-state';
import { createVoiceEventHandler } from '@voiceroom/call/engine/room/voice-events';
import { HAT_DROP_MS } from '@voiceroom/call/engine/room/participants';
import { mapWebCallEvent } from '@/features/room/adapters/web-call-transport';
import { defined } from '../helpers/assert';

beforeEach(() => {
  setActivePinia(createPinia());
  Object.assign(state, createInitialRoomState());
  state.peerId = 'me';
  state.roomId = 'room-1';
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

test('a peer that joins during the call gets a hat drop that lasts a moment', async () => {
  const handle = createVoiceEventHandler({
    leaveRoom: vi.fn(),
    showModeration: vi.fn(),
    showElsewhere: vi.fn(),
    showNotFound: vi.fn()
  });
  const event = defined(
    mapWebCallEvent({
      type: 'room.peer.joined',
      payload: {
        roomId: 'room-1',
        peer: {
          id: 'ada',
          name: 'Ада',
          hat: 'knit',
          avatarAccent: '',
          avatarColorKey: '',
          avatarUrl: '',
          accountUserId: 'user-ada',
          serverMuted: false
        }
      }
    }),
    'mapped peer joined'
  );

  await handle(event);

  const ada = defined(state.peers.get('ada'), 'the joined peer');
  expect(ada.hat).toBe('knit');
  expect(ada.hatDrop).toBe(true);
  vi.advanceTimersByTime(HAT_DROP_MS);
  expect(ada.hatDrop).toBe(false);
});
