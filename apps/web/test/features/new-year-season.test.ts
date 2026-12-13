import { createPinia } from 'pinia';
import { afterEach, expect, test, vi } from 'vitest';
import { useAppearanceStore } from '@/shared/appearance/appearance.store';
import { isNewYearSeason, isNewYearWindow, NEW_YEAR_FORCE_STORAGE_KEY } from '@/shared/season/new-year';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
  localStorage.clear();
  window.history.replaceState(null, '', '/');
});

test('a running app updates the holiday at the boundary and after returning to the tab', () => {
  vi.useFakeTimers({ now: new Date(2026, 11, 14, 23, 59, 59) });
  const appearance = useAppearanceStore(createPinia());
  const stop = appearance.observeNewYearEvent();
  try {
    expect(appearance.festiveDecor).toBe(false);
    expect(appearance.newYearEventActive).toBe(false);
    vi.advanceTimersByTime(1000);
    expect(appearance.festiveDecor).toBe(true);
    expect(appearance.newYearEventActive).toBe(true);

    vi.setSystemTime(new Date(2027, 0, 15));
    document.dispatchEvent(new Event('visibilitychange'));
    expect(appearance.festiveDecor).toBe(false);
    expect(appearance.newYearEventActive).toBe(false);
  } finally {
    stop();
  }
});

test('the window opens at the start of 15 December and closes at the end of 14 January, local time', () => {
  const edges: Array<[Date, boolean]> = [
    [new Date(2026, 11, 14, 23, 59, 59), false],
    [new Date(2026, 11, 15, 0, 0, 0), true],
    [new Date(2026, 11, 31, 23, 59, 59), true],
    [new Date(2027, 0, 1, 0, 0, 0), true],
    [new Date(2027, 0, 14, 23, 59, 59), true],
    [new Date(2027, 0, 15, 0, 0, 0), false],
    [new Date(2026, 5, 15), false],
    [new Date(2027, 11, 15), false],
    [new Date(2028, 0, 1), false]
  ];
  for (const [moment, active] of edges) expect(isNewYearWindow(moment), moment.toString()).toBe(active);
});

test('outside the window the season is off unless a dev override forces it', () => {
  const summer = new Date(2026, 6, 1);
  expect(isNewYearSeason(summer)).toBe(false);

  vi.stubEnv('VITE_NEW_YEAR_FORCE', '1');
  expect(isNewYearSeason(summer)).toBe(true);
});

test('the localStorage switch forces the season on in a dev build', () => {
  const summer = new Date(2026, 6, 1);
  localStorage.setItem(NEW_YEAR_FORCE_STORAGE_KEY, '1');

  expect(isNewYearSeason(summer)).toBe(true);
});

test('?newyear=1 turns the override on and remembers it; ?newyear=0 turns it off again', () => {
  const summer = new Date(2026, 6, 1);

  window.history.replaceState(null, '', '/?newyear=1');
  expect(isNewYearSeason(summer)).toBe(true);
  window.history.replaceState(null, '', '/');
  expect(isNewYearSeason(summer)).toBe(true);

  window.history.replaceState(null, '', '/?newyear=0');
  expect(isNewYearSeason(summer)).toBe(false);
  window.history.replaceState(null, '', '/');
  expect(isNewYearSeason(summer)).toBe(false);
});

test('a production build ignores every override', () => {
  const summer = new Date(2026, 6, 1);
  vi.stubEnv('DEV', false);
  vi.stubEnv('VITE_NEW_YEAR_FORCE', '1');
  localStorage.setItem(NEW_YEAR_FORCE_STORAGE_KEY, '1');
  window.history.replaceState(null, '', '/?newyear=1');

  expect(isNewYearSeason(summer)).toBe(false);
  expect(isNewYearSeason(new Date(2026, 11, 20))).toBe(true);
});
