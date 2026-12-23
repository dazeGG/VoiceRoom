// The list of themes as it is stored. Other tabs share it, so a write changes
// only the entries this tab changed.
import { isArray } from '@voiceroom/shared/guards';
import { readTheme, type Theme } from './theme-data';

export interface Change {
  /** `null` takes the theme out of storage. */
  theme: Theme | null;
  /** Where a theme that is not stored yet goes; at the end without it. */
  before?: string | undefined;
}

export function parseThemes(stored: string | null): Theme[] {
  try {
    const data: unknown = JSON.parse(stored ?? '[]');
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

export function applyChanges(themes: readonly Theme[], changes: ReadonlyMap<string, Change>): Theme[] {
  let result = [...themes];
  for (const [id, { theme, before }] of changes) {
    const index = result.findIndex((entry) => entry.id === id);
    result = result.filter((entry) => entry.id !== id);
    if (!theme) continue;
    const next = before === undefined ? -1 : result.findIndex((entry) => entry.id === before);
    const at = index >= 0 ? index : next >= 0 ? next : result.length;
    result.splice(at, 0, theme);
  }
  return result;
}
