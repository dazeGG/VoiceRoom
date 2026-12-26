// The New Year scene on a phone takes the place of the tiles, and of the tap that shows the controls.

import { fireEvent, render, screen } from '@testing-library/vue';
import { createPinia, setActivePinia } from 'pinia';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { nextTick } from 'vue';
import { state } from '@voiceroom/call/engine/core/room-runtime.store';
import { createInitialRoomState } from '@voiceroom/call/engine/model/room-state';
import { CHROME_HIDE_DELAY_MS, PORTRAIT_PHONE_QUERY } from '@/features/room/mobile-call-ui.store';
import { useMidnightStore } from '@/features/room/new-year/midnight.store';
import MobileCallStage from '@/features/room/components/MobileCallStage.vue';
import { useSessionStore } from '@/features/auth/session.store';
import { usePageStore } from '@/stores/page.store';
import { participant } from '../fixtures/participant';
import { authUser } from '../fixtures/users';
import { stubMatchMedia } from '../helpers/match-media';

vi.mock('@/platform/desktop-boundary', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getDesktopBoundaryPolicy: () => ({ platformClass: 'mobile', desktopAllowed: false })
}));

const MIDNIGHT = new Date(2027, 0, 1).getTime();

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
  vi.stubGlobal('fetch', () => Promise.reject(new Error('offline')));
  // The slider of the volume measures its thumb.
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    }
  );
  stubMatchMedia([PORTRAIT_PHONE_QUERY]);
  Object.assign(state, createInitialRoomState());
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  Object.assign(state, createInitialRoomState());
});

test('a tap on the scene brings the hidden controls back', async () => {
  vi.setSystemTime(MIDNIGHT - 9000);
  const pinia = createPinia();
  setActivePinia(pinia);
  const session = useSessionStore();
  session.loaded = true;
  session.user = authUser({ id: 'me' });
  usePageStore().screen = 'room';
  state.roomId = 'room';
  state.self = participant({ id: 'me', isLocal: true, name: 'Алина', newYearAt: MIDNIGHT });
  state.joined = true;
  const uninstall = useMidnightStore().install();
  render(MobileCallStage, { global: { plugins: [pinia] } });
  await nextTick();
  const scene = screen.getByRole('region', { name: 'Новогоднее поздравление' });
  const hidden = () => document.querySelector('.mobile-call--chrome-hidden') !== null;

  await vi.advanceTimersByTimeAsync(CHROME_HIDE_DELAY_MS);
  expect(hidden()).toBe(true);
  await fireEvent.click(screen.getByRole('button', { name: 'Выключить звук поздравления' }));
  expect(hidden()).toBe(true);
  await fireEvent.click(scene);
  expect(hidden()).toBe(false);

  // Past midnight the hat card is there; its button must not bring the dock under the finger.
  await vi.advanceTimersByTimeAsync(9000 - CHROME_HIDE_DELAY_MS + 1000);
  await vi.advanceTimersByTimeAsync(CHROME_HIDE_DELAY_MS - 1000);
  expect(hidden()).toBe(true);
  await fireEvent.click(screen.getByRole('button', { name: 'Получаем…' }).closest('.midnight-card') ?? scene);
  expect(hidden()).toBe(true);
  uninstall();
});
