import { isArray, isRecord } from '@voiceroom/shared/guards';
import { GRAPHITE_BACKGROUND, themeVariables, type ThemeSeed } from '@voiceroom/ui-kit/theme-colors';
import { createPinia, setActivePinia } from 'pinia';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { SAFE_MODE_KEY, SPLASH_BACKGROUND, SPLASH_SURFACE } from '@/shared/theme/startup-splash';
import {
  DEFAULT_THEME,
  THEMES,
  THEMES_STORAGE_KEY,
  THEME_STORAGE_KEY,
  paintStartupTheme,
  useThemeStore,
  type ThemeDraft
} from '@/shared/theme/theme.store';

const sunset: ThemeDraft = {
  name: 'Sunset',
  seed: { accent: '#ff9e6d', background: '#1d1222', radius: 14, overrides: {} },
  css: 'body { color: red; }'
};
const root = document.documentElement;
const cleanups: (() => void)[] = [];

function startStore() {
  const store = useThemeStore(createPinia());
  const stop = store.initTheme();
  cleanups.push(() => {
    stop();
    store.$dispose();
  });
  return store;
}

function themeMeta() {
  const meta = document.createElement('meta');
  meta.name = 'theme-color';
  meta.content = '#131416';
  document.head.append(meta);
  cleanups.push(() => meta.remove());
  return meta;
}

beforeEach(() => {
  localStorage.clear();
  setActivePinia(createPinia());
});

afterEach(() => {
  vi.restoreAllMocks();
  useThemeStore().select(DEFAULT_THEME);
  for (const cleanup of cleanups.splice(0)) cleanup();
  root.classList.remove('theme--graphite-volt');
  root.style.removeProperty(SPLASH_BACKGROUND);
  root.style.removeProperty(SPLASH_SURFACE);
  localStorage.clear();
  sessionStorage.clear();
});

test('standard themes use their class and the existing browser color', () => {
  const meta = themeMeta();
  const store = startStore();
  const before = document.styleSheets.length;
  expect(store.themes.map(({ name }) => name)).toEqual(['Graphite Volt', 'Graphite Ice', 'Graphite Coral']);
  expect(store.select('graphite-ice')).toBe(true);
  expect(root.classList.contains('theme--graphite-ice')).toBe(true);
  expect(root.classList.contains('theme--graphite-volt')).toBe(false);
  expect(document.styleSheets).toHaveLength(before);
  expect(meta.content).toBe('#131416');
});

test('persists custom themes and restores the active choice in a fresh store', () => {
  const store = startStore();
  const meta = themeMeta();
  expect(store.add(sunset)).toBe(true);
  const own = store.active;
  expect(own).toMatchObject({ ...sunset, standard: false });
  expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe(own.id);
  const stored: unknown = JSON.parse(localStorage.getItem(THEMES_STORAGE_KEY) ?? 'null');
  expect(stored).toEqual([own]);

  const reloaded = startStore();
  expect(reloaded.themes).toHaveLength(4);
  expect(reloaded.active).toEqual(own);
  expect(root.classList.contains('theme--graphite-volt')).toBe(true);
  expect(root.getAttribute('style')).toBeNull();
  expect(getComputedStyle(root).getPropertyValue('--vr-bg')).toBe(sunset.seed.background);
  expect(getComputedStyle(document.body).color).not.toBe('rgb(255, 0, 0)');
  expect(meta.content).toBe(sunset.seed.background);
});

test.each([
  '{',
  '{"themes":[]}',
  '[{"id":"foreign","name":"Foreign","css":"","seed":{"accent":"red"}}]',
  '[{"id":"foreign","name":"Foreign","css":"","seed":{"accent":"#ff9e6d","background":"#1d1222","radius":16,"overrides":{}}}]',
  '[{"id":"foreign","name":"Foreign","css":"","seed":{"accent":"#ff9e6d","background":"#1d1222","radius":10,"overrides":{"line":"red"}}}]'
])('falls back to the standard themes when saved data is invalid', (data) => {
  localStorage.setItem(THEMES_STORAGE_KEY, data);
  localStorage.setItem(THEME_STORAGE_KEY, 'foreign');
  const store = startStore();
  expect(store.themes).toHaveLength(3);
  expect(store.active.id).toBe(DEFAULT_THEME);
});

test('keeps the readable themes when one saved entry is broken', () => {
  const own = { id: 'custom-1', name: 'Sunset', css: '', seed: sunset.seed };
  localStorage.setItem(THEMES_STORAGE_KEY, JSON.stringify([{ ...own, id: 'broken', seed: {} }, own]));
  expect(startStore().themes.map(({ id }) => id)).toEqual([...THEMES.map(({ id }) => id), 'custom-1']);
});

test('keeps edits and selections usable when localStorage refuses writes', () => {
  const store = startStore();
  const denied = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw new DOMException('Quota unavailable', 'QuotaExceededError');
  });
  expect(store.add(sunset)).toBe(false);
  const own = store.active;
  expect(own.name).toBe('Sunset');
  expect(getComputedStyle(root).getPropertyValue('--vr-bg')).toBe(sunset.seed.background);
  expect(store.select('graphite-coral')).toBe(false);
  expect(store.active.id).toBe('graphite-coral');
  expect(store.select(own.id)).toBe(false);
  denied.mockRestore();
  expect(store.select(own.id)).toBe(true);
  expect(startStore().active).toEqual(own);
});

test('handles denied reads at startup', () => {
  vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
    throw new DOMException('Storage unavailable', 'SecurityError');
  });
  expect(startStore().active.id).toBe(DEFAULT_THEME);
});

test('reloads selection and custom definitions on a localStorage event', () => {
  const store = startStore();
  localStorage.setItem(THEMES_STORAGE_KEY, JSON.stringify([{ ...sunset, id: 'sunset-from-other-tab' }]));
  localStorage.setItem(THEME_STORAGE_KEY, 'sunset-from-other-tab');
  window.dispatchEvent(new StorageEvent('storage', { storageArea: sessionStorage, key: THEME_STORAGE_KEY }));
  expect(store.active.id).toBe(DEFAULT_THEME);

  window.dispatchEvent(new StorageEvent('storage', { storageArea: localStorage, key: THEME_STORAGE_KEY }));
  expect(store.active.name).toBe('Sunset');
  expect(getComputedStyle(root).getPropertyValue('--vr-bg')).toBe(sunset.seed.background);
  localStorage.clear();
  window.dispatchEvent(new StorageEvent('storage', { storageArea: localStorage }));
  expect(store.active.id).toBe(DEFAULT_THEME);
  expect(store.themes).toHaveLength(3);
});

test('edits a standard theme in place and resets it to class-only colors', () => {
  const store = startStore();
  const meta = themeMeta();
  const before = document.styleSheets.length;
  expect(store.select('graphite-ice')).toBe(true);
  expect(store.update('graphite-ice', sunset)).toBe(true);
  expect(store.isChanged('graphite-ice')).toBe(true);
  expect(store.active).toMatchObject({ ...sunset, id: 'graphite-ice', standard: true });
  expect(store.themes).toHaveLength(3);
  expect(root.classList.contains('theme--graphite-volt')).toBe(true);
  expect(document.styleSheets).toHaveLength(before + 1);
  expect(meta.content).toBe('#1d1222');
  expect(store.remove('graphite-ice')).toBe(false);

  expect(store.reset('graphite-ice')).toBe(true);
  expect(store.isChanged('graphite-ice')).toBe(false);
  expect(store.active.name).toBe('Graphite Ice');
  expect(root.classList.contains('theme--graphite-ice')).toBe(true);
  expect(document.styleSheets).toHaveLength(before);
  expect(meta.content).toBe('#131416');
  expect(localStorage.getItem(THEMES_STORAGE_KEY)).toBe('[]');
});

test('restores a removed theme at its original position and activates it', () => {
  const store = startStore();
  store.add(sunset);
  const removed = store.active;
  store.add({ ...sunset, name: 'Another sunset' });
  store.select(removed.id);
  const originalIndex = store.themes.indexOf(removed);
  expect(store.remove(removed.id)).toBe(true);
  expect(store.active.id).toBe(DEFAULT_THEME);
  expect(store.themes).not.toContainEqual(removed);
  expect(store.restore(removed, originalIndex)).toBe(true);
  expect(store.themes[originalIndex]).toEqual(removed);
  expect(store.active).toEqual(removed);
  expect(store.restore(removed, originalIndex)).toBe(false);
});

test('previews repeatedly in one sheet without persisting or reporting to the desktop', () => {
  const setTheme = vi.fn(async () => ({}));
  Object.defineProperty(window, 'voiceRoomDesktopAppIcon', { configurable: true, value: { setTheme } });
  cleanups.push(() => Reflect.deleteProperty(window, 'voiceRoomDesktopAppIcon'));
  const store = startStore();
  const meta = themeMeta();
  const before = document.styleSheets.length;
  store.select('graphite-ice');
  setTheme.mockClear();

  store.preview(sunset.seed, sunset.css);
  expect(store.active.id).toBe('graphite-ice');
  expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe('graphite-ice');
  expect(localStorage.getItem(THEMES_STORAGE_KEY)).toBeNull();
  expect(document.styleSheets).toHaveLength(before + 1);
  expect(meta.content).toBe(sunset.seed.background);
  store.preview({ ...sunset.seed, overrides: { bg: '#050314' } });
  expect(document.styleSheets).toHaveLength(before + 1);
  expect(meta.content).toBe('#050314');

  store.clearPreview();
  expect(document.styleSheets).toHaveLength(before);
  expect(root.classList.contains('theme--graphite-ice')).toBe(true);
  expect(meta.content).toBe('#131416');
  expect(setTheme).not.toHaveBeenCalled();
  store.add(sunset);
  expect(setTheme).toHaveBeenLastCalledWith('graphite-coral');
});

test('updates and removes only its own constructable stylesheet', () => {
  class ConstructableSheet extends CSSStyleSheet {
    override replaceSync(css: string): void {
      while (this.cssRules.length) this.deleteRule(0);
      this.insertRule(css);
    }
  }
  vi.stubGlobal('CSSStyleSheet', ConstructableSheet);
  const other = new ConstructableSheet();
  Object.defineProperty(document, 'adoptedStyleSheets', { configurable: true, writable: true, value: [other] });
  cleanups.push(() => Reflect.deleteProperty(document, 'adoptedStyleSheets'));

  const store = startStore();
  store.preview(sunset.seed);
  const own = document.adoptedStyleSheets[1];
  expect(document.adoptedStyleSheets).toEqual([other, own]);
  expect(own?.cssRules[0]?.cssText).toContain('--vr-bg: #1d1222');
  store.preview({ ...sunset.seed, overrides: { bg: '#050314' } });
  expect(document.adoptedStyleSheets[1]).toBe(own);
  expect(own?.cssRules[0]?.cssText).toContain('--vr-bg: #050314');
  store.clearPreview();
  expect(document.adoptedStyleSheets).toEqual([other]);
});

const saved = (id: string, name: string, extra: Record<string, unknown> = {}) => ({
  id,
  name,
  css: '',
  seed: sunset.seed,
  ...extra
});
const storedNames = () => {
  const stored: unknown = JSON.parse(localStorage.getItem(THEMES_STORAGE_KEY) ?? 'null');
  return isArray(stored) ? stored.map((entry) => (isRecord(entry) ? entry.name : entry)) : stored;
};
/** Another tab writes the list; no `storage` event has arrived here yet. */
const otherTabWrites = (...themes: unknown[]) => localStorage.setItem(THEMES_STORAGE_KEY, JSON.stringify(themes));
const readThemes = (): unknown => JSON.parse(localStorage.getItem(THEMES_STORAGE_KEY) ?? '[]');
const refuseWrites = () =>
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw new DOMException('Quota unavailable', 'QuotaExceededError');
  });

test('adds to the themes another tab saved instead of overwriting them', () => {
  const store = startStore();
  store.add({ ...sunset, name: 'Mine' });
  otherTabWrites(...[readThemes()].flat(), saved('custom-other', 'Theirs'));
  expect(store.add({ ...sunset, name: 'Second' })).toBe(true);
  expect(storedNames()).toEqual(['Mine', 'Theirs', 'Second']);
  expect(store.themes.slice(3).map(({ name }) => name)).toEqual(['Mine', 'Theirs', 'Second']);
});

test('after a failed write still sees other tabs, and writes only its own changes over theirs', () => {
  otherTabWrites(saved('custom-a', 'Changed here'), saved('custom-b', 'Removed here'), saved('custom-c', 'Theirs'));
  const store = startStore();
  const denied = refuseWrites();
  expect(store.add({ ...sunset, name: 'Added here' })).toBe(false);
  expect(store.update('custom-a', { name: 'Renamed here' })).toBe(false);
  expect(store.remove('custom-b')).toBe(false);
  denied.mockRestore();

  otherTabWrites(
    saved('custom-a', 'Changed here'),
    saved('custom-b', 'Removed here'),
    saved('custom-c', 'Renamed there'),
    saved('custom-d', 'Added there')
  );
  window.dispatchEvent(new StorageEvent('storage', { storageArea: localStorage, key: THEMES_STORAGE_KEY }));
  const names = ['Renamed here', 'Renamed there', 'Added there', 'Added here'];
  expect(store.themes.slice(3).map(({ name }) => name)).toEqual(names);

  expect(store.select('graphite-ice')).toBe(true);
  expect(storedNames()).toEqual(names);
});

test('a theme deleted in another tab is not brought back by an unrelated save', () => {
  otherTabWrites(saved('custom-a', 'Deleted there'));
  const store = startStore();
  otherTabWrites();
  expect(store.update('custom-a', { name: 'Back' })).toBe(false);
  store.add(sunset);
  expect(storedNames()).toEqual(['Sunset']);
});

test('keeps what it cannot read through every change of the list', () => {
  const newer = saved('custom-newer', 'Newer', { seed: { ...sunset.seed, radius: 40 }, shape: 2 });
  const junk = 'not a theme';
  const extended = saved('custom-a', 'Extended', {
    tag: 'kept',
    seed: { ...sunset.seed, glow: 1, overrides: { line: '#445566', sparkle: '#ffffff' } }
  });
  otherTabWrites(newer, junk, extended);
  const store = startStore();
  expect(store.themes.slice(3).map(({ name, seed }) => [name, seed.overrides])).toEqual([
    ['Extended', { line: '#445566' }]
  ]);

  store.add(sunset);
  store.update('custom-a', { name: 'Renamed' });
  expect(readThemes()).toEqual([
    newer,
    junk,
    {
      ...extended,
      name: 'Renamed',
      standard: false,
      seed: { ...sunset.seed, glow: 1, overrides: { line: '#445566', sparkle: '#ffffff' } }
    },
    expect.objectContaining({ name: 'Sunset' })
  ]);

  store.remove('custom-a');
  expect(readThemes()).toEqual([newer, junk, expect.objectContaining({ name: 'Sunset' })]);
});

// Leaving such a value would mean no theme could ever be saved on the device.
test.each(['{', '{"themes":[]}'])('leaves %s alone until a theme is saved over it', (value) => {
  localStorage.setItem(THEMES_STORAGE_KEY, value);
  const store = startStore();
  store.select('graphite-ice');
  expect(localStorage.getItem(THEMES_STORAGE_KEY)).toBe(value);
  expect(store.add(sunset)).toBe(true);
  expect(storedNames()).toEqual(['Sunset']);
});

const standardIce = { accent: '#66d5f7', background: '#0c0d0f', radius: 10, overrides: {} };

test.each([
  ['a renamed standard theme', 'graphite-ice', { name: 'Ночь' }],
  ['a standard theme with only CSS added', 'graphite-ice', { css: 'body {}' }],
  ['a standard theme given the colours of another', 'graphite-volt', { seed: standardIce }]
])('%s keeps the colours of the class', (_name, id, patch) => {
  const store = startStore();
  const meta = themeMeta();
  store.select(id);
  const before = document.styleSheets.length;
  expect(store.update(id, patch)).toBe(true);
  expect(root.classList.contains('theme--graphite-ice')).toBe(true);
  expect(document.styleSheets).toHaveLength(before);
  expect(meta.content).toBe('#131416');
});

test('standard colours are painted by their class in an own theme and in a preview', () => {
  const store = startStore();
  const before = document.styleSheets.length;
  store.add({ name: 'Copy', seed: standardIce, css: '' });
  expect(root.classList.contains('theme--graphite-ice')).toBe(true);
  expect(document.styleSheets).toHaveLength(before);

  store.select('graphite-volt');
  store.preview(standardIce, 'body {}');
  expect(root.classList.contains('theme--graphite-ice')).toBe(true);
  expect(document.styleSheets).toHaveLength(before);
});

const iceSeed: ThemeSeed = { accent: '#66d5f7', background: GRAPHITE_BACKGROUND, radius: 10, overrides: {} };

function saveTheme(id: string, seed: ThemeSeed, patch: { name?: string; css?: string } = {}): void {
  localStorage.setItem(
    THEMES_STORAGE_KEY,
    JSON.stringify([{ id, name: patch.name ?? 'Sunset', css: patch.css ?? '', seed }])
  );
  localStorage.setItem(THEME_STORAGE_KEY, id);
}

function expectSplash(seed: ThemeSeed, meta: HTMLMetaElement): void {
  const variables = themeVariables(seed);
  const background = variables['--vr-bg'];
  const surface = variables['--vr-surface-3'];
  if (background === undefined || surface === undefined) throw new Error('theme has no splash colours');
  expect(root.style.getPropertyValue(SPLASH_BACKGROUND)).toBe(background);
  expect(root.style.getPropertyValue(SPLASH_SURFACE)).toBe(surface);
  expect(meta.content).toBe(background);
  expect(root.style.getPropertyValue('--vr-bg')).toBe('');
  expect(root.style.getPropertyValue('--vr-surface-3')).toBe('');
}

function expectNoSplash(meta: HTMLMetaElement): void {
  expect(root.style.getPropertyValue(SPLASH_BACKGROUND)).toBe('');
  expect(root.style.getPropertyValue(SPLASH_SURFACE)).toBe('');
  expect(root.style.getPropertyValue('--vr-bg')).toBe('');
  expect(root.style.getPropertyValue('--vr-surface-3')).toBe('');
  expect(meta.content).toBe('#131416');
}

test('the startup palette paints the stored background and browser color before mounting the app', () => {
  const meta = themeMeta();
  saveTheme('custom-startup', sunset.seed);
  paintStartupTheme();
  expectSplash(sunset.seed, meta);
});

test('startup colours follow overrides of the saved theme', () => {
  const meta = themeMeta();
  const seed: ThemeSeed = { ...sunset.seed, overrides: { bg: '#221018', surface3: '#3a2438' } };
  saveTheme('custom-startup', seed);
  paintStartupTheme();
  expectSplash(seed, meta);
});

test.each([
  ['corrupt', '{'],
  ['an old object', JSON.stringify({ themes: [{ id: 'custom-startup' }] })]
])('startup paint ignores %s theme storage', (_name, stored) => {
  const meta = themeMeta();
  localStorage.setItem(THEMES_STORAGE_KEY, stored);
  localStorage.setItem(THEME_STORAGE_KEY, 'custom-startup');
  expect(() => paintStartupTheme()).not.toThrow();
  expectNoSplash(meta);
});

test('safe mode leaves the splash on the fallback colours', () => {
  const meta = themeMeta();
  const previous = window.location.href;
  window.history.replaceState(null, '', '/app?safe=1');
  try {
    saveTheme('custom-startup', sunset.seed);
    paintStartupTheme();
    expectNoSplash(meta);
    window.history.replaceState(null, '', previous);
    sessionStorage.setItem(SAFE_MODE_KEY, '1');
    paintStartupTheme();
    expectNoSplash(meta);
  } finally {
    window.history.replaceState(null, '', previous);
    sessionStorage.removeItem(SAFE_MODE_KEY);
  }
});

test('denied storage leaves the splash alone', () => {
  const meta = themeMeta();
  const denied = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
    throw new DOMException('denied', 'SecurityError');
  });
  try {
    expect(() => paintStartupTheme()).not.toThrow();
    expectNoSplash(meta);
  } finally {
    denied.mockRestore();
  }
});

test('the default theme and an untouched preset do not paint splash colours', () => {
  const meta = themeMeta();
  paintStartupTheme();
  expectNoSplash(meta);
  localStorage.setItem(THEME_STORAGE_KEY, 'graphite-volt');
  paintStartupTheme();
  expectNoSplash(meta);
  saveTheme('graphite-ice', iceSeed, { name: 'Ночь', css: 'body {}' });
  paintStartupTheme();
  expectNoSplash(meta);
});

test('a modified built-in preset paints its own splash colours', () => {
  const meta = themeMeta();
  const seed: ThemeSeed = { ...iceSeed, background: '#1d1222' };
  saveTheme('graphite-ice', seed, { name: 'Graphite Ice' });
  paintStartupTheme();
  expectSplash(seed, meta);
});

test('a saved theme that uses a built-in palette does not paint over the class', () => {
  const meta = themeMeta();
  saveTheme('custom-startup', iceSeed, { name: 'Copy' });
  paintStartupTheme();
  expectNoSplash(meta);
});
