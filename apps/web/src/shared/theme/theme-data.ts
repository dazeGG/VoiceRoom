import { isRecord } from '@voiceroom/shared/guards';
import {
  ACCENT_RANGE,
  BACKGROUND_RANGE,
  GRAPHITE_BACKGROUND,
  THEME_COLOR_KEYS,
  fitColor,
  toOklch,
  type ThemeSeed
} from '@voiceroom/ui-kit/theme-colors';

import { customCssFits } from './custom-css-support';

export const THEMES = [
  { id: 'graphite-volt', label: 'Graphite Volt', accent: '#c9f558' },
  { id: 'graphite-ice', label: 'Graphite Ice', accent: '#66d5f7' },
  { id: 'graphite-coral', label: 'Graphite Coral', accent: '#ff8c69' }
] as const;

export type ThemeId = (typeof THEMES)[number]['id'];
export const DEFAULT_THEME: ThemeId = 'graphite-volt';

export interface ThemeDraft {
  name: string;
  seed: ThemeSeed;
  css: string;
}

export interface Theme extends ThemeDraft {
  id: string;
  standard: boolean;
}

export function isThemeId(value: unknown): value is ThemeId {
  return THEMES.some(({ id }) => id === value);
}

export function standardTheme(preset: (typeof THEMES)[number]): Theme {
  return {
    id: preset.id,
    standard: true,
    name: preset.label,
    seed: { accent: preset.accent, background: GRAPHITE_BACKGROUND, radius: 10, overrides: {} },
    css: ''
  };
}

export function isChangedStandard(theme: Theme): boolean {
  const preset = THEMES.find(({ id }) => id === theme.id);
  return Boolean(
    preset &&
    (theme.name !== preset.label ||
      theme.css !== '' ||
      theme.seed.accent !== preset.accent ||
      theme.seed.background !== GRAPHITE_BACKGROUND ||
      theme.seed.radius !== 10 ||
      THEME_COLOR_KEYS.some((key) => theme.seed.overrides[key] !== undefined))
  );
}

function isHex(value: unknown): value is string {
  return typeof value === 'string' && /^#[\da-f]{6}$/i.test(value);
}

export function readSeed(value: unknown): ThemeSeed | undefined {
  if (!isRecord(value)) return undefined;
  const { accent, background, radius, overrides } = value;
  if (
    !isHex(accent) ||
    !isHex(background) ||
    typeof radius !== 'number' ||
    !Number.isInteger(radius) ||
    radius < 0 ||
    radius > 15 ||
    !isRecord(overrides)
  )
    return undefined;

  const colors: ThemeSeed['overrides'] = {};
  for (const [key, color] of Object.entries(overrides)) {
    const knownKey = THEME_COLOR_KEYS.find((candidate) => candidate === key);
    // A colour a newer version added: this one has nothing to paint with it.
    if (knownKey === undefined) continue;
    if (!isHex(color)) return undefined;
    colors[knownKey] = color.toLowerCase();
  }
  return {
    accent: fitColor(accent, ACCENT_RANGE),
    background: fitColor(background, BACKGROUND_RANGE),
    radius,
    overrides: colors
  };
}

export function readTheme(value: unknown): Theme | undefined {
  if (!isRecord(value)) return undefined;
  const { id, name, css } = value;
  if (
    typeof id !== 'string' ||
    !/^[\w-]{1,128}$/.test(id) ||
    typeof name !== 'string' ||
    !name.trim() ||
    typeof css !== 'string' ||
    !customCssFits(css)
  )
    return undefined;
  const seed = readSeed(value.seed);
  return seed && { id, name: name.trim(), css, seed, standard: isThemeId(id) };
}

export function nearestIconTheme(theme: Theme): ThemeId {
  if (isThemeId(theme.id) && !isChangedStandard(theme)) return theme.id;
  const { h, c } = toOklch(theme.seed.accent);
  if (c < 1e-7) return DEFAULT_THEME;
  let nearest: ThemeId = DEFAULT_THEME;
  let distance = Infinity;
  for (const preset of THEMES) {
    const delta = Math.abs(h - toOklch(preset.accent).h);
    const circularDistance = Math.min(delta, 360 - delta);
    if (circularDistance < distance) {
      nearest = preset.id;
      distance = circularDistance;
    }
  }
  return nearest;
}
