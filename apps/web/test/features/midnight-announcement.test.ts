// The live region of the New Year greeting speaks once, however the call changes afterwards.

import { render, screen } from '@testing-library/vue';
import { createPinia, setActivePinia } from 'pinia';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { nextTick } from 'vue';
import { state } from '@voiceroom/call/engine/core/room-runtime.store';
import { createInitialRoomState } from '@voiceroom/call/engine/model/room-state';
import MidnightBanner from '@/features/room/components/MidnightBanner.vue';
import { useMidnightStore } from '@/features/room/new-year/midnight.store';
import { useSessionStore } from '@/features/auth/session.store';
import { participant } from '../fixtures/participant';
import { authUser } from '../fixtures/users';

const MIDNIGHT = new Date(2027, 0, 1).getTime();
const HOUR = 60 * 60_000;

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
  vi.stubGlobal('fetch', () => Promise.reject(new Error('offline')));
  Object.assign(state, createInitialRoomState());
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  Object.assign(state, createInitialRoomState());
});

test('someone joining or leaving does not have the greeting read again', async () => {
  vi.setSystemTime(MIDNIGHT - 1000);
  const pinia = createPinia();
  setActivePinia(pinia);
  const session = useSessionStore();
  session.loaded = true;
  session.user = authUser({ id: 'me' });
  state.roomId = 'room';
  state.self = participant({ id: 'me', isLocal: true, name: 'Алина', accountUserId: 'me', newYearAt: MIDNIGHT });
  state.peers.set('max', participant({ id: 'max', name: 'Макс', newYearAt: MIDNIGHT }));
  state.joined = true;
  const midnight = useMidnightStore();
  const uninstall = midnight.install();
  render(MidnightBanner, { global: { plugins: [pinia] } });
  await nextTick();
  const spoken = () => screen.getByRole('status').textContent;
  expect(spoken()).toBe('');

  await vi.advanceTimersByTimeAsync(1000);
  const greeting = spoken();
  expect(greeting).toContain('Макс и вы встретили его вместе.');

  state.peers.set('vera', participant({ id: 'vera', name: 'Вера', newYearAt: MIDNIGHT + HOUR }));
  await nextTick();
  expect(midnight.text).toContain('Вера');
  expect(spoken()).toBe(greeting);

  await vi.advanceTimersByTimeAsync(8000);
  expect(midnight.phase).toBe('banner');
  state.peers.delete('vera');
  await nextTick();
  expect(spoken()).toBe(greeting);
  uninstall();
});
