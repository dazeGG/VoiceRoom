import { createPinia, setActivePinia } from 'pinia';
import { beforeEach, expect, test } from 'vitest';
import type { MyHats } from '@voiceroom/shared/contracts/hats';
import { useMyHatsStore } from '@/entities/hats/my-hats.store';
import { installFakeWebSocket } from '../fixtures/fake-websocket';
import { stubFetch } from '../fixtures/fetch';

function hats(overrides: Partial<MyHats> = {}): MyHats {
  return {
    season: true,
    worn: 'santa',
    heart: null,
    earned: [],
    progress: { antlersMinutes: 120, antlersGoalMinutes: 600 },
    ...overrides
  };
}

beforeEach(() => {
  setActivePinia(createPinia());
});

test('another session of the account changing its hats reaches the store', async () => {
  const sockets = installFakeWebSocket();
  stubFetch({ 'GET /api/hats': { body: { ok: true, hats: hats() } } });
  const store = useMyHatsStore();
  store.start();
  await expect.poll(() => store.hats).not.toBeNull();

  const socket = sockets.latest();
  socket.open();
  socket.receive({
    type: 'account.hats.updated',
    payload: { hats: hats({ worn: 'party', earned: ['party'] }) }
  });

  expect(store.shownHat).toBe('party');
});
