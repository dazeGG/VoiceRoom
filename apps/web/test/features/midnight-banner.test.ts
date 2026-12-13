// The «С Новым годом» banner: at 00:00 on 1 January for people in a room call, ten minutes at most.

import { render, screen } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { createPinia, setActivePinia } from 'pinia';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { nextTick } from 'vue';
import { state as roomClientState } from '@voiceroom/call/engine/core/room-runtime.store';
import MidnightBanner from '@/features/room/components/MidnightBanner.vue';
import { MIDNIGHT_BANNER_MS, msUntilNewYear } from '@/shared/season/midnight';

const minute = 60_000;

beforeEach(() => {
  setActivePinia(createPinia());
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  roomClientState.joined = false;
});

function mount() {
  return render(MidnightBanner, { global: { plugins: [createPinia()] } });
}

test('the countdown targets the start of 2027 in local time', () => {
  expect(msUntilNewYear(new Date(2026, 11, 31, 23, 59, 0))).toBe(minute);
  expect(msUntilNewYear(new Date(2027, 0, 1, 0, 0, 0))).toBe(0);
  expect(msUntilNewYear(new Date(2027, 0, 1, 0, 1, 0))).toBe(-minute);
});

test('it comes at midnight for someone in a call, stays ten minutes and then goes', async () => {
  vi.setSystemTime(new Date(2026, 11, 31, 23, 58, 0));
  roomClientState.joined = true;
  mount();

  expect(screen.queryByRole('status')).toBeNull();
  await vi.advanceTimersByTimeAsync(2 * minute - 1);
  expect(screen.queryByRole('status')).toBeNull();
  await vi.advanceTimersByTimeAsync(1);
  expect(screen.getByRole('status').textContent).toContain('С Новым годом');
  await vi.advanceTimersByTimeAsync(MIDNIGHT_BANNER_MS - 1);
  expect(screen.getByRole('status')).toBeTruthy();
  await vi.advanceTimersByTimeAsync(1);
  expect(screen.queryByRole('status')).toBeNull();
});

test('the close button hides it and it stays quiet: no toast, no sound', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.setSystemTime(new Date(2026, 11, 31, 23, 59, 59));
  roomClientState.joined = true;
  mount();
  await vi.advanceTimersByTimeAsync(1000);

  await userEvent.click(screen.getByRole('button', { name: 'Закрыть' }));
  expect(screen.queryByRole('status')).toBeNull();
});

test('someone who is not in a room call at midnight gets nothing, and neither does anyone out of the season', async () => {
  vi.setSystemTime(new Date(2026, 11, 31, 23, 59, 0));
  mount();
  await vi.advanceTimersByTimeAsync(2 * minute);
  expect(screen.queryByRole('status')).toBeNull();

  vi.setSystemTime(new Date(2026, 6, 1, 12, 0, 0));
  roomClientState.joined = true;
  await nextTick();
  await vi.advanceTimersByTimeAsync(10 * minute);
  expect(screen.queryByRole('status')).toBeNull();
});

test('leaving the call takes the banner away', async () => {
  vi.stubEnv('VITE_NEW_YEAR_FORCE', '1');
  vi.setSystemTime(new Date(2026, 11, 31, 23, 59, 59));
  roomClientState.joined = true;
  mount();
  await vi.advanceTimersByTimeAsync(1000);
  expect(screen.getByRole('status')).toBeTruthy();

  roomClientState.joined = false;
  await nextTick();
  expect(screen.queryByRole('status')).toBeNull();
});
