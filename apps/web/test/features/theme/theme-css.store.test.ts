import { createPinia } from 'pinia';
import { afterEach, expect, test, vi } from 'vitest';
import { applyTheme } from '@/shared/theme/apply-theme';
import { DEFAULT_THEME, GLOBAL_CSS_STORAGE_KEY, THEME_STORAGE_KEY, useThemeStore } from '@/shared/theme/theme.store';

vi.mock('@/shared/theme/apply-theme', () => ({ applyTheme: vi.fn() }));

const seed = { accent: '#ff9e6d', background: '#1d1222', radius: 14, overrides: {} };
const css = 'body { color: red }';
const cleanups: (() => void)[] = [];

function start(notify?: (enabled: boolean) => void) {
  const store = useThemeStore(createPinia());
  const stop = store.initTheme(notify);
  cleanups.push(stop);
  return store;
}

afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
  localStorage.clear();
  sessionStorage.clear();
  history.replaceState(null, '', '/');
});

test('applies saved CSS, coalesces draft typing, and clears a pending preview on selection', () => {
  vi.useFakeTimers();
  const store = start();
  store.update(DEFAULT_THEME, { css });
  expect(store.isChanged(DEFAULT_THEME)).toBe(true);
  // The colours are still the standard ones, so the class keeps painting them.
  expect(applyTheme).toHaveBeenLastCalledWith(DEFAULT_THEME, undefined, css);
  store.preview(seed, css);
  expect(applyTheme).toHaveBeenLastCalledWith(DEFAULT_THEME, seed, css);
  store.preview(seed, 'body { color: green }');
  vi.advanceTimersByTime(180);
  store.preview(seed, 'body { color: blue }');
  vi.advanceTimersByTime(180);
  expect(applyTheme).toHaveBeenLastCalledWith(DEFAULT_THEME, seed, css);
  vi.advanceTimersByTime(100);
  expect(applyTheme).toHaveBeenLastCalledWith(DEFAULT_THEME, seed, 'body { color: blue }');
  store.preview(seed, css);
  store.select('graphite-ice');
  vi.runAllTimers();
  expect(applyTheme).toHaveBeenLastCalledWith('graphite-ice');
});

test('consumes safe=1, remembers the mode on reload and enables CSS on explicit selection', () => {
  const prior = start();
  prior.add({ name: 'Sunset', seed, css });
  const selected = prior.active.id;
  cleanups.pop()?.();
  history.replaceState({ position: 2 }, '', '/app?keep=2&safe=1#where');
  const notify = vi.fn();
  const safe = start(notify);
  expect(safe.safeMode).toBe(true);
  expect(notify).toHaveBeenCalledWith(true);
  expect(location.pathname + location.search + location.hash).toBe('/app?keep=2#where');
  const currentHistory: { readonly state: unknown } = history;
  expect(currentHistory.state).toEqual({ position: 2 });
  expect(applyTheme).toHaveBeenLastCalledWith(DEFAULT_THEME);
  expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe(selected);

  cleanups.pop()?.();
  const reloaded = start();
  expect(reloaded.safeMode).toBe(true);
  reloaded.preview(seed, css);
  expect(applyTheme).toHaveBeenLastCalledWith(DEFAULT_THEME, seed);
  reloaded.update(selected, { name: 'Saved in safe mode' });
  expect(reloaded.safeMode).toBe(true);
  expect(reloaded.active.name).toBe('Saved in safe mode');
  expect(applyTheme).toHaveBeenLastCalledWith(DEFAULT_THEME);
  reloaded.select(selected);
  expect(reloaded.safeMode).toBe(false);
  expect(applyTheme).toHaveBeenLastCalledWith(DEFAULT_THEME, seed, css);
});

test('toggles with the physical shortcut from a focused input and ignores key repeat', () => {
  const store = start();
  store.select('graphite-ice');
  const input = document.createElement('input');
  document.body.append(input);
  cleanups.push(() => input.remove());
  input.focus();
  const press = (repeat = false) =>
    input.dispatchEvent(
      new KeyboardEvent('keydown', {
        code: 'KeyT',
        key: 'Unidentified',
        ctrlKey: true,
        altKey: true,
        shiftKey: true,
        bubbles: true,
        cancelable: true,
        repeat
      })
    );
  expect(press()).toBe(false);
  expect(store.safeMode).toBe(true);
  expect(applyTheme).toHaveBeenLastCalledWith(DEFAULT_THEME);
  press(true);
  expect(store.safeMode).toBe(true);
  press();
  expect(store.safeMode).toBe(false);
  expect(applyTheme).toHaveBeenLastCalledWith('graphite-ice');
});

const globalCss = ':root { --radius-10: 0 }';

test('the global CSS goes over every theme and its CSS, and over a draft', () => {
  const store = start();
  expect(store.setGlobalCss(globalCss)).toBe(true);
  expect(applyTheme).toHaveBeenLastCalledWith(DEFAULT_THEME, undefined, globalCss);
  store.select('graphite-ice');
  expect(applyTheme).toHaveBeenLastCalledWith('graphite-ice', undefined, globalCss);
  store.add({ name: 'Sunset', seed, css });
  expect(applyTheme).toHaveBeenLastCalledWith(DEFAULT_THEME, seed, css, globalCss);
  store.preview({ ...seed, radius: 2 });
  expect(applyTheme).toHaveBeenLastCalledWith(DEFAULT_THEME, { ...seed, radius: 2 }, globalCss);

  store.select('graphite-ice');
  expect(store.setGlobalCss('')).toBe(true);
  expect(applyTheme).toHaveBeenLastCalledWith('graphite-ice');
  expect(localStorage.getItem(GLOBAL_CSS_STORAGE_KEY)).toBeNull();
});

test('the global CSS is there after a reload, follows other tabs and is off in safe mode', () => {
  localStorage.setItem(GLOBAL_CSS_STORAGE_KEY, globalCss);
  history.replaceState(null, '', '/app?safe=1');
  const store = start();
  expect(store.globalCss).toBe(globalCss);
  expect(applyTheme).toHaveBeenLastCalledWith(DEFAULT_THEME);
  store.leaveSafeMode();
  expect(applyTheme).toHaveBeenLastCalledWith(DEFAULT_THEME, undefined, globalCss);

  localStorage.setItem(GLOBAL_CSS_STORAGE_KEY, css);
  window.dispatchEvent(new StorageEvent('storage', { storageArea: localStorage, key: GLOBAL_CSS_STORAGE_KEY }));
  expect(applyTheme).toHaveBeenLastCalledWith(DEFAULT_THEME, undefined, css);
});

test('global CSS the device refuses to store works until the app is closed, and too much of it is not taken', () => {
  const store = start();
  const denied = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw new DOMException('full', 'QuotaExceededError');
  });
  expect(store.setGlobalCss(globalCss)).toBe(false);
  denied.mockRestore();
  window.dispatchEvent(new StorageEvent('storage', { storageArea: localStorage, key: THEME_STORAGE_KEY }));
  expect(applyTheme).toHaveBeenLastCalledWith(DEFAULT_THEME, undefined, globalCss);

  expect(store.setGlobalCss('a'.repeat(1_000_001))).toBe(false);
  expect(store.globalCss).toBe(globalCss);
});
