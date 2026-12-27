// Paints the boot splash before the app module runs. The two colours are
// splash-only variables on the root (read by index.html). They are not
// `--vr-*`: an inline theme variable on the root would win over the theme
// the app applies once it starts.
import { readStorage } from '@voiceroom/ui/storage';
import { THEME_COLOR_KEYS, themeVariables, type ThemeSeed } from '@voiceroom/ui-kit/theme-colors';
import { THEMES, standardTheme, type Theme } from './theme-data';
import { parseEntries, readableThemes } from './theme-storage';

export const THEME_STORAGE_KEY = 'voiceroom.theme';
export const THEMES_STORAGE_KEY = 'voiceroom.themes';
export const SAFE_MODE_KEY = 'voiceroom.theme.safe';
/** Read by the boot splash in index.html. Not a theme token. */
export const SPLASH_BACKGROUND = '--splash-bg';
/** Read by the boot splash mark in index.html. Not a theme token. */
export const SPLASH_SURFACE = '--splash-surface';

const HEX_COLOR = /^#[\da-f]{6}$/i;

/** `?safe=1` or the safe-mode flag from an earlier visit of this tab. */
export function startupSafeMode(): boolean {
  const href = globalThis.location?.href;
  if (href && new URL(href).searchParams.get('safe') === '1') return true;
  try {
    return globalThis.sessionStorage.getItem(SAFE_MODE_KEY) === '1';
  } catch {
    return false;
  }
}

/** The theme the splash would paint: a saved one, otherwise an untouched preset. */
export function readSavedTheme(): Theme | undefined {
  const id = readStorage(THEME_STORAGE_KEY);
  const themes = readableThemes(parseEntries(readStorage(THEMES_STORAGE_KEY)));
  const preset = THEMES.find((candidate) => candidate.id === id);
  return themes.find((candidate) => candidate.id === id) ?? (preset ? standardTheme(preset) : undefined);
}

/**
 * An untouched built-in seed. Compared directly so the head script does not
 * carry the theme-code encoder; `readTheme` has already fitted the colours,
 * which is the form `encodeTheme` would treat as that preset.
 */
function isStandardSeed(seed: ThemeSeed): boolean {
  return THEMES.some((preset) => {
    const standard = standardTheme(preset).seed;
    return (
      seed.accent === standard.accent &&
      seed.background === standard.background &&
      seed.radius === standard.radius &&
      THEME_COLOR_KEYS.every((key) => seed.overrides[key] === undefined)
    );
  });
}

/**
 * Sets the splash colours from the saved theme. A standard preset, safe mode,
 * or storage that cannot be read leaves the document's fallback colours.
 */
export function paintStartupSplash(): void {
  const root = globalThis.document?.documentElement;
  if (!root || startupSafeMode()) return;
  const theme = readSavedTheme();
  if (!theme || isStandardSeed(theme.seed)) return;
  const variables = themeVariables(theme.seed);
  const background = variables['--vr-bg'];
  const surface = variables['--vr-surface-3'];
  if (!background || !surface || !HEX_COLOR.test(background) || !HEX_COLOR.test(surface)) return;
  root.style.setProperty(SPLASH_BACKGROUND, background);
  root.style.setProperty(SPLASH_SURFACE, surface);
  const meta = root.ownerDocument.querySelector('meta[name="theme-color"]');
  if (meta instanceof HTMLMetaElement) meta.content = background;
}
