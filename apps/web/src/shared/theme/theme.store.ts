import { defineStore } from 'pinia';
import { computed, ref, shallowRef } from 'vue';
import { isArray } from '@voiceroom/shared/guards';
import { readStorage } from '@voiceroom/ui/storage';
import type { ThemeSeed } from '@voiceroom/ui-kit/theme-colors';
import { reportDesktopAppIconTheme } from '@/platform/desktop-app-icon';
import { newId } from '@/shared/new-id';
import { applyTheme } from './apply-theme';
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

function allThemes(saved: Theme[]): Theme[] {
  return [
    ...THEMES.map((preset) => saved.find(({ id }) => id === preset.id) ?? standardTheme(preset)),
    ...saved.filter((theme) => !theme.standard)
  ];
}

export const useThemeStore = defineStore('theme', () => {
  const themes = shallowRef(allThemes([]));
  const activeId = ref<string>(DEFAULT_THEME);
  const draft = shallowRef<Pick<ThemeDraft, 'seed' | 'css'>>();
  const active = computed(() => themes.value.find(({ id }) => id === activeId.value) ?? standardTheme(THEMES[0]));
  let themesDirty = false;
  let selectionDirty = false;

  function isChanged(id: string): boolean {
    const theme = themes.value.find((candidate) => candidate.id === id);
    return theme !== undefined && isChangedStandard(theme);
  }

  function paint(): void {
    const current = active.value;
    if (draft.value) applyTheme(DEFAULT_THEME, draft.value.seed);
    else if (!current.standard || isChangedStandard(current)) applyTheme(DEFAULT_THEME, current.seed);
    else applyTheme(current.id);
  }

  function load(): void {
    if (!themesDirty) themes.value = allThemes(readStoredThemes(readStorage(THEMES_STORAGE_KEY)));
    if (!selectionDirty) {
      const id = readStorage(THEME_STORAGE_KEY);
      activeId.value = themes.value.find((theme) => theme.id === id)?.id ?? DEFAULT_THEME;
    }
    paint();
    void reportDesktopAppIconTheme(nearestIconTheme(active.value));
  }

  function onStorage(event: StorageEvent): void {
    if (event.storageArea !== localStorage) return;
    if (event.key === null || event.key === THEMES_STORAGE_KEY || event.key === THEME_STORAGE_KEY) load();
  }

  function initTheme(): () => void {
    load();
    globalThis.window?.addEventListener('storage', onStorage);
    return () => globalThis.window?.removeEventListener('storage', onStorage);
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
    draft.value = undefined;
    paint();
    void reportDesktopAppIconTheme(nearestIconTheme(active.value));
    return persist();
  }

  function select(id: string): boolean {
    return themes.value.some((theme) => theme.id === id) && commit(id);
  }

  function preview(seed: ThemeSeed, css = ''): void {
    const validSeed = readSeed(seed);
    if (!validSeed) return;
    draft.value = { seed: validSeed, css };
    paint();
  }

  function clearPreview(): void {
    draft.value = undefined;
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
