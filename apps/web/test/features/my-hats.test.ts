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

test('the store loads the account hats and shows the worn one only in the season', async () => {
  installFakeWebSocket();
  stubFetch({ 'GET /api/hats': { body: { ok: true, hats: hats() } } });
  const store = useMyHatsStore();

  store.start();
  await expect.poll(() => store.hats).not.toBeNull();
  expect(store.shownHat).toBe('santa');

  store.stop();
  expect(store.hats).toBeNull();
  expect(store.shownHat).toBeNull();
});

test('a worn hat out of season is stored but not shown', async () => {
  installFakeWebSocket();
  stubFetch({ 'GET /api/hats': { body: { ok: true, hats: hats({ season: false, heart: 'knit' }) } } });
  const store = useMyHatsStore();

  store.start();
  await expect.poll(() => store.hats).not.toBeNull();

  expect(store.shownHat).toBeNull();
  expect(store.heartHat).toBe('knit');
});

test('choosing a hat and the heart call the API and keep its answer', async () => {
  installFakeWebSocket();
  const { calls } = stubFetch({
    'PUT /api/hats/worn': { body: { ok: true, hats: hats({ worn: 'knit' }) } },
    'PUT /api/hats/heart': { body: { ok: true, hats: hats({ worn: 'knit', heart: 'knit' }) } }
  });
  const store = useMyHatsStore();

  expect(await store.wear('knit')).toBe(true);
  expect(store.shownHat).toBe('knit');
  expect(await store.setHeart('knit')).toBe(true);
  expect(store.heartHat).toBe('knit');
  expect(calls).toEqual([
    { method: 'PUT', url: '/api/hats/worn', body: { hat: 'knit' } },
    { method: 'PUT', url: '/api/hats/heart', body: { hat: 'knit' } }
  ]);
});

test('a refused choice shows its text in place and keeps the previous hats', async () => {
  installFakeWebSocket();
  stubFetch({
    'GET /api/hats': { body: { ok: true, hats: hats() } },
    'PUT /api/hats/worn': {
      status: 403,
      body: { ok: false, error: 'not earned', code: 'hat_not_available' }
    }
  });
  const store = useMyHatsStore();
  store.start();
  await expect.poll(() => store.hats).not.toBeNull();

  expect(await store.wear('antlers')).toBe(false);

  expect(store.failure).not.toBe('');
  expect(store.failure).not.toBe('not earned');
  expect(store.shownHat).toBe('santa');
});
