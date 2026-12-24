// The list of themes as it is stored. It is shared with other tabs and with
// other versions of the app, so a write changes only the entries this tab
// changed; everything else goes back as it was.
import { isArray, isRecord } from '@voiceroom/shared/guards';
import { THEME_COLOR_KEYS } from '@voiceroom/ui-kit/theme-colors';
import { readTheme, type Theme } from './theme-data';

export interface Entry {
  raw: unknown;
  /** Absent when this build cannot read the entry. */
  theme: Theme | undefined;
}

export interface Change {
  /** `null` takes the theme out of storage. */
  theme: Theme | null;
  /** Where a theme that is not stored yet goes; at the end without it. */
  before?: string | undefined;
}

/** A value that is not a list holds no entries: the first theme saved replaces it. */
export function parseEntries(stored: string | null): Entry[] {
  try {
    const data: unknown = JSON.parse(stored ?? '[]');
    return isArray(data) ? data.map((raw) => ({ raw, theme: readTheme(raw) })) : [];
  } catch {
    return [];
  }
}

export function readableThemes(entries: readonly Entry[]): Theme[] {
  const themes = new Map<string, Theme>();
  for (const { theme } of entries) if (theme && !themes.has(theme.id)) themes.set(theme.id, theme);
  return [...themes.values()];
}

const idOf = ({ raw }: Entry): unknown => (isRecord(raw) ? raw.id : undefined);

/** What a newer version stored in an entry stays with it when the theme is changed here. */
function written(theme: Theme, previous?: Entry): Entry {
  const raw = previous?.theme && isRecord(previous.raw) ? previous.raw : undefined;
  if (!raw || !isRecord(raw.seed) || !isRecord(raw.seed.overrides)) return { raw: theme, theme };
  const known: readonly string[] = THEME_COLOR_KEYS;
  const unknown = Object.fromEntries(Object.entries(raw.seed.overrides).filter(([key]) => !known.includes(key)));
  const seed = { ...raw.seed, ...theme.seed, overrides: { ...unknown, ...theme.seed.overrides } };
  return { raw: { ...raw, ...theme, seed }, theme };
}

export function applyChanges(entries: readonly Entry[], changes: ReadonlyMap<string, Change>): Entry[] {
  let result = [...entries];
  for (const [id, { theme, before }] of changes) {
    const index = result.findIndex((entry) => idOf(entry) === id);
    const previous = result[index];
    result = result.filter((entry) => idOf(entry) !== id);
    if (!theme) continue;
    const next = before === undefined ? -1 : result.findIndex((entry) => idOf(entry) === before);
    const at = index >= 0 ? index : next >= 0 ? next : result.length;
    result.splice(at, 0, written(theme, previous));
  }
  return result;
}
