import { defineStore } from 'pinia';
import { computed, ref, shallowRef } from 'vue';
import { isArray } from '@voiceroom/shared/guards';
import { readStorage } from '@voiceroom/ui/storage';
import type { ThemeSeed } from '@voiceroom/ui-kit/theme-colors';
import { reportDesktopAppIconTheme } from '@/platform/desktop-app-icon';
import { newId } from '@/shared/new-id';
import { applyTheme } from './apply-theme';
import { loadCustomCssCompiler } from './custom-css-sheets';
import {
  DEFAULT_THEME,
  THEMES,
  isChangedStandard,
  isThemeId,
  nearestIconTheme,
  readSeed,
  readTheme,
  standardTheme,
  type Theme,
  type ThemeDraft
} from './theme-data';

export { DEFAULT_THEME, THEMES, isThemeId, type Theme, type ThemeDraft, type ThemeId } from './theme-data';

export const THEME_STORAGE_KEY = 'voiceroom.theme';
export const THEMES_STORAGE_KEY = 'voiceroom.themes';
const SAFE_MODE_KEY = 'voiceroom.theme.safe';
const PREVIEW_CSS_DELAY = 250;

function readStoredThemes(raw: string | null): Theme[] {
  try {
    const data: unknown = JSON.parse(raw ?? '[]');
    if (!isArray(data)) return [];
    const themes = new Map<string, Theme>();
    for (const value of data) {
      const theme = readTheme(value);
      // One unreadable entry must not take the other themes with it.
      if (theme && !themes.has(theme.id)) themes.set(theme.id, theme);
    }
    return [...themes.values()];
  } catch {
    return [];
  }
}

/** For the start of the app: a saved theme with CSS is painted with it at once, not a moment later. */
export async function preloadThemeCss(): Promise<void> {
  const id = readStorage(THEME_STORAGE_KEY);
  const theme = readStoredThemes(readStorage(THEMES_STORAGE_KEY)).find((candidate) => candidate.id === id);
  if (theme?.css) await loadCustomCssCompiler();
}

function allThemes(saved: Theme[]): Theme[] {
  return [
    ...THEMES.map((preset) => saved.find(({ id }) => id === preset.id) ?? standardTheme(preset)),
    ...saved.filter((theme) => !theme.standard)
  ];
}

export const useThemeStore = defineStore('theme', () => {
  const themes = shallowRef(allThemes([]));
  const activeId = ref<string>(DEFAULT_THEME);
  const draft = shallowRef<ThemeSeed>();
  const safeMode = ref(false);
  let onSafeModeChange: ((enabled: boolean) => void) | undefined;
  let previewTimer: ReturnType<typeof setTimeout> | undefined;
  let previewCss = '';
  const active = computed(() => themes.value.find(({ id }) => id === activeId.value) ?? standardTheme(THEMES[0]));
  let themesDirty = false;
  let selectionDirty = false;

  function isChanged(id: string): boolean {
    const theme = themes.value.find((candidate) => candidate.id === id);
    return theme !== undefined && isChangedStandard(theme);
  }

  function paint(): void {
    const current = active.value;
    if (draft.value) applyTheme(DEFAULT_THEME, draft.value, safeMode.value ? '' : previewCss);
    else if (safeMode.value) applyTheme(DEFAULT_THEME);
    else if (!current.standard || isChangedStandard(current)) applyTheme(DEFAULT_THEME, current.seed, current.css);
    else applyTheme(current.id);
  }

  function reportIcon(): void {
    void reportDesktopAppIconTheme(safeMode.value ? DEFAULT_THEME : nearestIconTheme(active.value));
  }

  function rememberSafeMode(enabled: boolean): void {
    safeMode.value = enabled;
    try {
      if (enabled) sessionStorage.setItem(SAFE_MODE_KEY, '1');
      else sessionStorage.removeItem(SAFE_MODE_KEY);
    } catch {
      // The in-memory escape hatch also works when storage is disabled.
    }
  }

  function setSafeMode(enabled: boolean): void {
    if (enabled === safeMode.value) return;
    rememberSafeMode(enabled);
    paint();
    reportIcon();
    onSafeModeChange?.(enabled);
  }

  function leaveSafeMode(): void {
    setSafeMode(false);
  }

  function onShortcut(event: KeyboardEvent): void {
    if (event.code !== 'KeyT' || !event.ctrlKey || !event.altKey || !event.shiftKey || event.metaKey) return;
    event.preventDefault();
    event.stopPropagation();
    if (!event.repeat) {
      if (!safeMode.value) resetPreview();
      setSafeMode(!safeMode.value);
    }
  }

  function load(): void {
    if (!themesDirty) themes.value = allThemes(readStoredThemes(readStorage(THEMES_STORAGE_KEY)));
    if (!selectionDirty) {
      const id = readStorage(THEME_STORAGE_KEY);
      activeId.value = themes.value.find((theme) => theme.id === id)?.id ?? DEFAULT_THEME;
    }
    // Choosing one of the other themes with CSS should not wait for the compiler.
    if (themes.value.some((theme) => theme.css)) void loadCustomCssCompiler();
    paint();
    reportIcon();
  }

  function onStorage(event: StorageEvent): void {
    if (event.storageArea !== localStorage) return;
    if (event.key === null || event.key === THEMES_STORAGE_KEY || event.key === THEME_STORAGE_KEY) load();
  }

  function initTheme(notify?: (enabled: boolean) => void): () => void {
    onSafeModeChange = notify;
    const browser = globalThis.window;
    if (browser) {
      const url = new URL(browser.location.href);
      let storedSafeMode = false;
      try {
        storedSafeMode = sessionStorage.getItem(SAFE_MODE_KEY) === '1';
      } catch {
        // The URL remains available when session storage is disabled.
      }
      const requested = url.searchParams.get('safe') === '1';
      if (url.searchParams.has('safe')) {
        url.searchParams.delete('safe');
        const history: { readonly state: unknown } = browser.history;
        browser.history.replaceState(history.state, '', url);
      }
      if (requested || storedSafeMode) rememberSafeMode(true);
    }
    load();
    if (safeMode.value) notify?.(true);
    browser?.addEventListener('storage', onStorage);
    browser?.addEventListener('keydown', onShortcut, true);
    return () => {
      browser?.removeEventListener('storage', onStorage);
      browser?.removeEventListener('keydown', onShortcut, true);
      resetPreview();
      onSafeModeChange = undefined;
    };
  }

  function persist(): boolean {
    try {
      if (themesDirty) {
        localStorage.setItem(
          THEMES_STORAGE_KEY,
          JSON.stringify(themes.value.filter((theme) => !theme.standard || isChangedStandard(theme)))
        );
        themesDirty = false;
      }
      if (selectionDirty) {
        localStorage.setItem(THEME_STORAGE_KEY, activeId.value);
        selectionDirty = false;
      }
      return true;
    } catch {
      return false;
    }
  }

  function commit(id: string, nextThemes?: Theme[]): boolean {
    if (nextThemes) {
      themes.value = nextThemes;
      themesDirty = true;
    }
    activeId.value = id;
    selectionDirty = true;
    resetPreview();
    paint();
    reportIcon();
    return persist();
  }

  function select(id: string): boolean {
    if (!themes.value.some((theme) => theme.id === id)) return false;
    const saved = commit(id);
    leaveSafeMode();
    return saved;
  }

  function preview(seed: ThemeSeed, css = ''): void {
    const validSeed = readSeed(seed);
    if (!validSeed) return;
    // Only typing is delayed: a preview must not open without the CSS on screen.
    const opening = draft.value === undefined;
    draft.value = validSeed;
    clearTimeout(previewTimer);
    if (opening || !css) previewCss = css;
    else if (css !== previewCss) {
      previewTimer = setTimeout(() => {
        previewCss = css;
        if (!safeMode.value) paint();
      }, PREVIEW_CSS_DELAY);
    }
    paint();
  }

  function resetPreview(): void {
    clearTimeout(previewTimer);
    draft.value = undefined;
    previewCss = '';
  }

  function clearPreview(): void {
    resetPreview();
    paint();
  }

  function add(input: ThemeDraft): boolean {
    const theme = readTheme({ ...input, id: `custom-${newId()}` });
    return theme !== undefined && commit(theme.id, [...themes.value, theme]);
  }

  function update(id: string, patch: Partial<ThemeDraft>): boolean {
    const current = themes.value.find((theme) => theme.id === id);
    if (!current) return false;
    const updated = readTheme({ ...current, ...patch, id });
    return (
      updated !== undefined &&
      commit(
        id,
        themes.value.map((theme) => (theme.id === id ? updated : theme))
      )
    );
  }

  function remove(id: string): boolean {
    if (isThemeId(id) || !themes.value.some((theme) => theme.id === id)) return false;
    return commit(
      activeId.value === id ? DEFAULT_THEME : activeId.value,
      themes.value.filter((theme) => theme.id !== id)
    );
  }

  function restore(input: Theme, index: number): boolean {
    const theme = readTheme(input);
    if (!theme || theme.standard || !Number.isInteger(index) || themes.value.some(({ id }) => id === theme.id))
      return false;
    const next = [...themes.value];
    next.splice(Math.max(THEMES.length, index), 0, theme);
    return commit(theme.id, next);
  }

  function reset(id: string): boolean {
    const preset = THEMES.find((theme) => theme.id === id);
    if (!preset) return false;
    return commit(
      activeId.value,
      themes.value.map((theme) => (theme.id === id ? standardTheme(preset) : theme))
    );
  }

  return {
    themes,
    active,
    initTheme,
    safeMode,
    leaveSafeMode,
    preview,
    clearPreview,
    select,
    add,
    update,
    remove,
    restore,
    reset,
    isChanged,
    setTheme: select
  };
});
