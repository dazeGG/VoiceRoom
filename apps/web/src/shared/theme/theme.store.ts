import { defineStore } from 'pinia';
import { computed, ref, shallowRef } from 'vue';
import { readStorage } from '@voiceroom/ui/storage';
import { themeVariables, type ThemeSeed } from '@voiceroom/ui-kit/theme-colors';
import { reportDesktopAppIconTheme } from '@/platform/desktop-app-icon';
import { newId } from '@/shared/new-id';
import { applyTheme } from './apply-theme';
import { loadCustomCssCompiler } from './custom-css-sheets';
import { customCssFits } from './custom-css-support';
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
import { standardPreset } from './theme-match';
import { applyChanges, parseEntries, readableThemes, type Change, type Entry } from './theme-storage';

export { DEFAULT_THEME, THEMES, isThemeId, type Theme, type ThemeDraft, type ThemeId } from './theme-data';

export const THEME_STORAGE_KEY = 'voiceroom.theme';
export const THEMES_STORAGE_KEY = 'voiceroom.themes';
/** The CSS that stays on whichever theme is chosen. */
export const GLOBAL_CSS_STORAGE_KEY = 'voiceroom.css';
const SAFE_MODE_KEY = 'voiceroom.theme.safe';
const PREVIEW_CSS_DELAY = 250;

function savedTheme(): Theme | undefined {
  const id = readStorage(THEME_STORAGE_KEY);
  const themes = readableThemes(parseEntries(readStorage(THEMES_STORAGE_KEY)));
  const preset = THEMES.find((candidate) => candidate.id === id);
  return themes.find((candidate) => candidate.id === id) ?? (preset && standardTheme(preset));
}

export function paintStartupTheme(): void {
  if (startupSafeMode()) return;
  const theme = savedTheme();
  if (!theme || standardPreset(theme.seed)) return;
  const variables = themeVariables(theme.seed);
  const background = variables['--vr-bg'] ?? theme.seed.background;
  const splash = document.querySelector<HTMLElement>('.boot-splash');
  splash?.style.setProperty('--vr-bg', background);
  splash?.style.setProperty('--vr-surface-3', variables['--vr-surface-3'] ?? '');
  const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  if (meta) meta.content = background;
}

function startupSafeMode(): boolean {
  if (new URL(window.location.href).searchParams.get('safe') === '1') return true;
  try {
    return sessionStorage.getItem(SAFE_MODE_KEY) === '1';
  } catch {
    return false;
  }
}

/** For the start of the app: saved CSS is on screen at once, not a moment later. */
export async function preloadThemeCss(): Promise<void> {
  if (startupSafeMode()) return;
  if (savedTheme()?.css || readStorage(GLOBAL_CSS_STORAGE_KEY)) await loadCustomCssCompiler();
}

const untouched = THEMES.map(standardTheme);

function allThemes(saved: Theme[]): Theme[] {
  return [
    ...untouched.map((standard) => saved.find(({ id }) => id === standard.id) ?? standard),
    ...saved.filter((theme) => !theme.standard)
  ];
}

export const useThemeStore = defineStore('theme', () => {
  const themes = shallowRef(allThemes([]));
  const activeId = ref<string>(DEFAULT_THEME);
  const draft = shallowRef<ThemeSeed>();
  const globalCss = ref('');
  const safeMode = ref(false);
  let onSafeModeChange: ((enabled: boolean) => void) | undefined;
  let previewTimer: ReturnType<typeof setTimeout> | undefined;
  let previewCss = '';
  const active = computed(() => themes.value.find(({ id }) => id === activeId.value) ?? standardTheme(THEMES[0]));
  let selectionDirty = false;
  let globalCssDirty = false;
  // The stored text the list was built from, what it holds with this tab's
  // changes on top, and the changes the device has not taken yet.
  let seen: string | null = null;
  let entries: Entry[] = [];
  const changes = new Map<string, Change>();

  function show(next: Entry[]): void {
    entries = next;
    themes.value = allThemes(readableThemes(entries));
  }

  /** Takes in what another tab wrote since; this tab's changes stay on top of it. */
  function merge(): void {
    const stored = readStorage(THEMES_STORAGE_KEY);
    if (stored === seen) return;
    seen = stored;
    show(applyChanges(parseEntries(stored), changes));
  }

  function change(id: string, next: Change): void {
    // A later change of a theme that was never written keeps its place.
    const combined = { before: changes.get(id)?.before, ...next };
    changes.set(id, combined);
    show(applyChanges(entries, new Map([[id, combined]])));
  }

  /** Whether the theme is still there, another tab's changes included. */
  function has(id: string): boolean {
    merge();
    return themes.value.some((theme) => theme.id === id);
  }

  function isChanged(id: string): boolean {
    const theme = themes.value.find((candidate) => candidate.id === id);
    return theme !== undefined && isChangedStandard(theme);
  }

  // The seed alone decides between a standard class and generated colours, so
  // a new name or CSS never shifts them. CSS goes on top of either, and the
  // global CSS on top of the theme's: it must look the same with every theme.
  function applySeed(seed: ThemeSeed, themeCss: string): void {
    const preset = standardPreset(seed);
    const css = safeMode.value ? [] : [themeCss, globalCss.value].filter(Boolean);
    if (!preset) applyTheme(DEFAULT_THEME, seed, ...css);
    else if (css.length) applyTheme(preset.id, undefined, ...css);
    else applyTheme(preset.id);
  }

  function paint(): void {
    if (draft.value) applySeed(draft.value, previewCss);
    else if (safeMode.value) applyTheme(DEFAULT_THEME);
    else applySeed(active.value.seed, active.value.css);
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
    merge();
    if (!selectionDirty) {
      const id = readStorage(THEME_STORAGE_KEY);
      activeId.value = themes.value.find((theme) => theme.id === id)?.id ?? DEFAULT_THEME;
    }
    if (!globalCssDirty) globalCss.value = readStorage(GLOBAL_CSS_STORAGE_KEY) ?? '';
    // Choosing one of the other themes with CSS should not wait for the compiler.
    if (globalCss.value || themes.value.some((theme) => theme.css)) void loadCustomCssCompiler();
    paint();
    reportIcon();
  }

  function onStorage(event: StorageEvent): void {
    if (event.storageArea !== localStorage) return;
    const { key } = event;
    if (key === null || [THEMES_STORAGE_KEY, THEME_STORAGE_KEY, GLOBAL_CSS_STORAGE_KEY].includes(key)) load();
  }

  function initTheme(notify?: (enabled: boolean) => void): () => void {
    onSafeModeChange = notify;
    const browser = globalThis.window;
    if (browser) {
      const url = new URL(browser.location.href);
      const requested = startupSafeMode();
      if (url.searchParams.has('safe')) {
        url.searchParams.delete('safe');
        const history: { readonly state: unknown } = browser.history;
        browser.history.replaceState(history.state, '', url);
      }
      if (requested) rememberSafeMode(true);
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
      if (changes.size) {
        const stored = JSON.stringify(entries.map(({ raw }) => raw));
        localStorage.setItem(THEMES_STORAGE_KEY, stored);
        seen = stored;
        changes.clear();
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

  /** Applies the CSS to every theme; `false` when the device did not keep it. */
  function setGlobalCss(css: string): boolean {
    if (!customCssFits(css)) return false;
    globalCss.value = css;
    paint();
    try {
      if (css) localStorage.setItem(GLOBAL_CSS_STORAGE_KEY, css);
      else localStorage.removeItem(GLOBAL_CSS_STORAGE_KEY);
      globalCssDirty = false;
    } catch {
      globalCssDirty = true;
    }
    return !globalCssDirty;
  }

  function commit(id: string): boolean {
    activeId.value = id;
    selectionDirty = true;
    resetPreview();
    paint();
    reportIcon();
    return persist();
  }

  function select(id: string): boolean {
    if (!has(id)) return false;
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
    if (!theme) return false;
    merge();
    change(theme.id, { theme });
    return commit(theme.id);
  }

  function update(id: string, patch: Partial<ThemeDraft>): boolean {
    merge();
    const current = themes.value.find((theme) => theme.id === id);
    if (!current) return false;
    const updated = readTheme({ ...current, ...patch, id });
    if (!updated) return false;
    change(id, { theme: updated.standard && !isChangedStandard(updated) ? null : updated });
    return commit(id);
  }

  function remove(id: string): boolean {
    if (isThemeId(id) || !has(id)) return false;
    change(id, { theme: null });
    return commit(activeId.value === id ? DEFAULT_THEME : activeId.value);
  }

  function restore(input: Theme, index: number): boolean {
    const theme = readTheme(input);
    if (!theme || theme.standard || !Number.isInteger(index) || has(theme.id)) return false;
    change(theme.id, { theme, before: themes.value[Math.max(THEMES.length, index)]?.id });
    return commit(theme.id);
  }

  function reset(id: string): boolean {
    if (!isThemeId(id)) return false;
    merge();
    change(id, { theme: null });
    return commit(activeId.value);
  }

  return {
    has,
    themes,
    active,
    globalCss,
    setGlobalCss,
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
