// How a theme code relates to the themes on this device.

import type { ThemeSeed } from '@voiceroom/ui-kit/theme-colors';
import { encodeTheme } from './theme-code';
import { isChangedStandard, standardTheme, THEMES, type Theme } from './theme-data';

export const hasCode = (theme: Theme, seed: ThemeSeed): boolean => encodeTheme(theme.seed) === encodeTheme(seed);

/** The theme that pressing «Применить» selects instead of adding a copy. */
export function existingTheme(themes: readonly Theme[], seed: ThemeSeed): Theme | undefined {
  return (
    themes.find((theme) => theme.standard && !isChangedStandard(theme) && hasCode(theme, seed)) ??
    themes.find((theme) => !theme.standard && hasCode(theme, seed))
  );
}

/**
 * The standard theme with these colours and radius. Its class paints them, on
 * screen and in pictures: colours generated from the same seed differ slightly.
 */
export const standardPreset = (seed: ThemeSeed) => THEMES.find((theme) => hasCode(standardTheme(theme), seed));

export function standardClass(seed: ThemeSeed): string | undefined {
  const preset = standardPreset(seed);
  return preset && `theme--${preset.id}`;
}
