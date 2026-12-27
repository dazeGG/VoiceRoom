export const THEME_COLOR_KEYS = [
  'bg',
  'surface',
  'surface2',
  'surface3',
  'line',
  'text',
  'text2',
  'ink',
  'speaking',
  'online',
  'danger',
  'warning'
] as const;

export type ThemeColorKey = (typeof THEME_COLOR_KEYS)[number];

export interface ThemeSeed {
  accent: string;
  background: string;
  radius: number;
  overrides: Partial<Record<ThemeColorKey, string>>;
}

export interface ColorRange {
  minLightness: number;
  maxLightness: number;
  maxChroma: number;
}

export const ACCENT_RANGE: ColorRange = { minLightness: 0.722, maxLightness: 1, maxChroma: 0.4 };
export const BACKGROUND_RANGE: ColorRange = { minLightness: 0.121, maxLightness: 0.219, maxChroma: 0.044 };
/** Panels, cards and the ink on an accent. The lightest one still leaves 4.5:1 to every light colour. */
const DARK_RANGE: ColorRange = { minLightness: 0, maxLightness: 0.305, maxChroma: 0.08 };

/**
 * What each colour may be set to by hand. The interface is always dark: what is
 * drawn dark stays dark, what is read on it stays light.
 */
export const OVERRIDE_RANGES: Readonly<Record<ThemeColorKey, ColorRange>> = {
  bg: { ...BACKGROUND_RANGE, minLightness: 0 },
  surface: DARK_RANGE,
  surface2: DARK_RANGE,
  surface3: DARK_RANGE,
  line: { minLightness: 0.17, maxLightness: 0.5, maxChroma: 0.4 },
  text: { minLightness: 0.85, maxLightness: 1, maxChroma: 0.1 },
  text2: { minLightness: 0.715, maxLightness: 1, maxChroma: 0.1 },
  ink: DARK_RANGE,
  speaking: ACCENT_RANGE,
  online: ACCENT_RANGE,
  // White text sits on it, and it is text itself: only the middle works for both.
  danger: { minLightness: 0.58, maxLightness: 0.64, maxChroma: 0.4 },
  warning: ACCENT_RANGE
};
export const FULL_RANGE: ColorRange = { minLightness: 0, maxLightness: 1, maxChroma: 0.4 };
export const GRAPHITE_BACKGROUND = '#0c0d0f';

const radians = Math.PI / 180;
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

function linearChannel(hex: string, offset: number): number {
  const channel = Number.parseInt(hex.slice(offset, offset + 2), 16) / 255;
  return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
}

function toOklab(hex: string): { l: number; a: number; b: number } {
  const r = linearChannel(hex, 1);
  const g = linearChannel(hex, 3);
  const b = linearChannel(hex, 5);
  const long = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const medium = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const short = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return {
    l: 0.2104542553 * long + 0.793617785 * medium - 0.0040720468 * short,
    a: 1.9779984951 * long - 2.428592205 * medium + 0.4505937099 * short,
    b: 0.0259040371 * long + 0.7827717662 * medium - 0.808675766 * short
  };
}

export function toOklch(hex: string): { l: number; c: number; h: number } {
  const { l, a, b } = toOklab(hex);
  const c = Math.hypot(a, b);
  return { l, c, h: c < 1e-7 ? 0 : (Math.atan2(b, a) / radians + 360) % 360 };
}

function toLinearRgb(l: number, c: number, h: number): [number, number, number] {
  const a = c * Math.cos(h * radians);
  const b = c * Math.sin(h * radians);
  const long = (l + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const medium = (l - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const short = (l - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    4.0767416621 * long - 3.3077115913 * medium + 0.2309699292 * short,
    -1.2684380046 * long + 2.6097574011 * medium - 0.3413193965 * short,
    -0.0041960863 * long - 0.7034186147 * medium + 1.707614701 * short
  ];
}

export function maxChroma(l: number, h: number): number {
  let low = 0;
  let high = FULL_RANGE.maxChroma;
  for (let step = 0; step < 14; step++) {
    const chroma = (low + high) / 2;
    if (toLinearRgb(l, chroma, h).every((channel) => channel >= 0 && channel <= 1)) low = chroma;
    else high = chroma;
  }
  return low;
}

export function fromOklch(l: number, c: number, h: number): string {
  const lightness = clamp(l, 0, 1);
  const channels = toLinearRgb(lightness, clamp(c, 0, maxChroma(lightness, h)), h);
  return (
    '#' +
    channels
      .map((linear) => {
        const srgb = linear <= 0.0031308 ? 12.92 * linear : 1.055 * linear ** (1 / 2.4) - 0.055;
        return Math.round(clamp(srgb, 0, 1) * 255)
          .toString(16)
          .padStart(2, '0');
      })
      .join('')
  );
}

function isInRange(l: number, c: number, range: ColorRange): boolean {
  return l >= range.minLightness && l <= range.maxLightness && c <= range.maxChroma;
}

export function fitColor(hex: string, range: ColorRange): string {
  const { l, c, h } = toOklch(hex);
  if (isInRange(l, c, range)) return hex.toLowerCase();
  const fitted = fromOklch(clamp(l, range.minLightness, range.maxLightness), Math.min(c, range.maxChroma), h);
  const rounded = toOklch(fitted);
  if (isInRange(rounded.l, rounded.c, range)) return fitted;
  // Leave room for 8-bit RGB rounding at the range boundaries.
  const margin = Math.min(0.004, (range.maxLightness - range.minLightness) / 2);
  return fromOklch(
    clamp(l, range.minLightness + margin, range.maxLightness - margin),
    Math.min(c, Math.max(0, range.maxChroma - 0.004)),
    h
  );
}

export function tintBackground(accent: string): string {
  const { c, h } = toOklch(accent);
  return fitColor(fromOklch(0.17, Math.min(0.036, c * 0.3), h), BACKGROUND_RANGE);
}

/** The seed with every colour inside its range, wherever it came from. */
export function fitSeed(seed: ThemeSeed): ThemeSeed {
  const overrides: ThemeSeed['overrides'] = {};
  for (const key of THEME_COLOR_KEYS) {
    const color = seed.overrides[key];
    if (color) overrides[key] = fitColor(color, OVERRIDE_RANGES[key]);
  }
  return {
    accent: fitColor(seed.accent, ACCENT_RANGE),
    background: fitColor(seed.background, BACKGROUND_RANGE),
    radius: seed.radius,
    overrides
  };
}

const graphite = toOklch(GRAPHITE_BACKGROUND);

function palette(seed: ThemeSeed) {
  const { accent, background, overrides } = fitSeed(seed);
  const { l, c, h } = toOklch(background);
  const accentLch = toOklch(accent);
  const shift = l - graphite.l;
  const surface = (lightness: number, chroma = 0.006) => fromOklch(lightness + shift, (c * chroma) / graphite.c, h);
  const text = (lightness: number, chroma = 0.006) => fromOklch(lightness, Math.min(c, chroma), h);

  const colors: Record<ThemeColorKey | 'accent', string> = {
    bg: background,
    surface: surface(0.175, 0.005),
    surface2: surface(0.195),
    surface3: surface(0.24),
    line: '#ffffff',
    text: text(0.96, 0.003),
    text2: text(0.72),
    accent,
    ink: fromOklch(0.2, 0.04, accentLch.h),
    speaking: accent,
    online: fromOklch(0.78, 0.14, 155),
    danger: fromOklch(0.6, 0.19, 25),
    warning: fromOklch(0.8, 0.14, 83),
    ...overrides
  };
  return { colors, surface, text, accentLch };
}

export function themeColors(seed: ThemeSeed): Record<ThemeColorKey | 'accent', string> {
  return palette(seed).colors;
}

function withAlpha(hex: string, opacity: number): string {
  return (
    hex +
    Math.round(opacity * 255)
      .toString(16)
      .padStart(2, '0')
  );
}

export function themeVariables(seed: ThemeSeed): Record<`--${string}`, string> {
  const { colors, surface, text, accentLch } = palette(seed);
  const { accent, danger, line } = colors;
  const variables: Record<`--${string}`, string> = {
    '--vr-bg': colors.bg,
    '--vr-surface': colors.surface,
    '--vr-surface-2': colors.surface2,
    '--vr-surface-3': colors.surface3,
    '--vr-surface-2-hover': surface(0.21),
    '--vr-surface-3-hover': surface(0.28),
    '--vr-line': seed.overrides.line ? line : 'oklch(100% 0 0 / 0.07)',
    '--vr-line-strong': seed.overrides.line ? line : 'oklch(100% 0 0 / 0.12)',
    '--vr-text': colors.text,
    '--vr-text-2': colors.text2,
    '--vr-text-3': text(0.54),
    '--vr-text-muted': text(0.71),
    '--vr-accent': accent,
    '--vr-accent-gradient-end': fromOklch(accentLch.l, Math.min(0.13, accentLch.c), accentLch.h + 50),
    '--vr-accent-hover': fromOklch(accentLch.l + 0.05, accentLch.c * 0.83, accentLch.h),
    '--vr-accent-ink': colors.ink,
    '--vr-accent-soft': withAlpha(accent, 0.09),
    '--vr-accent-soft-hover': withAlpha(accent, 0.16),
    '--vr-accent-line': withAlpha(accent, 0.32),
    '--vr-speaking': colors.speaking,
    '--vr-online': colors.online,
    '--vr-danger': danger,
    '--vr-danger-soft': withAlpha(danger, 0.14),
    '--vr-danger-off': withAlpha(danger, 0.18),
    '--vr-danger-hover': withAlpha(danger, 0.1),
    '--vr-on-danger': '#ffffff',
    '--vr-warning': colors.warning,
    '--vr-badge-muted-bg': surface(0.3),
    '--vr-badge-muted-ink': text(0.68),
    '--vr-dock-bg': withAlpha(surface(0.19), 0.92),
    '--vr-scrim': withAlpha(surface(0.12, 0.005), 0.78),
    '--vr-video-bg': surface(0.13, 0.005)
  };
  for (const radius of [4, 6, 8, 10, 12, 16, 20, 24]) {
    variables[`--radius-${radius}`] = `${(radius * seed.radius) / 10}px`;
  }
  return variables;
}

export function colorDistance(first: string, second: string): number {
  const a = toOklab(first);
  const b = toOklab(second);
  return Math.hypot(a.l - b.l, a.a - b.a, a.b - b.b);
}
