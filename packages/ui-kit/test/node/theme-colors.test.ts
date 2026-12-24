import { expect, test } from 'vitest';
import {
  ACCENT_RANGE,
  BACKGROUND_RANGE,
  FULL_RANGE,
  GRAPHITE_BACKGROUND,
  OVERRIDE_RANGES,
  THEME_COLOR_KEYS,
  colorDistance,
  fitColor,
  fromOklch,
  maxChroma,
  themeColors,
  themeVariables,
  tintBackground,
  toOklch,
  type ColorRange,
  type ThemeSeed
} from '../../src/theme-colors';

const ice: ThemeSeed = { accent: '#66d5f7', background: GRAPHITE_BACKGROUND, radius: 10, overrides: {} };

function luminance(hex: string): number {
  const linear = (offset: number) => {
    const channel = Number.parseInt(hex.slice(offset, offset + 2), 16) / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * linear(1) + 0.7152 * linear(3) + 0.0722 * linear(5);
}

function contrast(first: string, second: string): number {
  const a = luminance(first) + 0.05;
  const b = luminance(second) + 0.05;
  return Math.max(a, b) / Math.min(a, b);
}

test('graphite with the Ice seed stays close to the built-in Ice palette', () => {
  const variables = themeVariables(ice);
  const cssColors = {
    '--vr-bg': fromOklch(0.155, 0.005, 260),
    '--vr-surface': fromOklch(0.175, 0.005, 260),
    '--vr-surface-2': fromOklch(0.195, 0.006, 260),
    '--vr-surface-3': fromOklch(0.24, 0.006, 260),
    '--vr-surface-2-hover': fromOklch(0.21, 0.006, 260),
    '--vr-surface-3-hover': fromOklch(0.28, 0.006, 260),
    '--vr-text': fromOklch(0.96, 0.003, 260),
    '--vr-text-2': fromOklch(0.72, 0.006, 260),
    '--vr-text-3': fromOklch(0.54, 0.006, 260),
    '--vr-text-muted': fromOklch(0.71, 0.006, 260),
    '--vr-accent': fromOklch(0.84, 0.12, 220),
    '--vr-accent-hover': fromOklch(0.89, 0.1, 220),
    '--vr-accent-ink': fromOklch(0.2, 0.04, 230),
    '--vr-speaking': fromOklch(0.84, 0.12, 220),
    '--vr-online': fromOklch(0.78, 0.14, 155),
    '--vr-danger': fromOklch(0.6, 0.19, 25),
    '--vr-warning': fromOklch(0.8, 0.14, 83),
    '--vr-badge-muted-bg': fromOklch(0.3, 0.006, 260),
    '--vr-badge-muted-ink': fromOklch(0.68, 0.006, 260),
    '--vr-video-bg': fromOklch(0.13, 0.005, 260)
  };
  for (const [token, expected] of Object.entries(cssColors)) {
    const actual = Object.entries(variables).find(([name]) => name === token)?.[1];
    if (!actual) throw new Error('Missing theme variable ' + token);
    expect(colorDistance(actual, expected), token).toBeLessThan(0.025);
  }
  expect(variables['--vr-line']).toBe('oklch(100% 0 0 / 0.07)');
  expect(variables['--vr-line-strong']).toBe('oklch(100% 0 0 / 0.12)');
});

test('theme overrides and radius apply to the generated variables', () => {
  const vars = themeVariables({
    ...ice,
    radius: 15,
    overrides: { bg: '#1d1222', line: '#445566', speaking: '#ff00ff', danger: '#ee4040' }
  });
  expect(vars).toMatchObject({
    '--vr-bg': '#1d1222',
    '--vr-line': '#445566',
    '--vr-speaking': fitColor('#ff00ff', ACCENT_RANGE),
    '--vr-danger': '#ee4040',
    '--vr-danger-soft': '#ee404024',
    '--vr-danger-off': '#ee40402e',
    '--vr-danger-hover': '#ee40401a',
    '--radius-4': '6px',
    '--radius-10': '15px',
    '--radius-24': '36px'
  });
  expect(themeVariables({ ...ice, radius: 0 })['--radius-10']).toBe('0px');
  expect(themeVariables(ice)['--radius-10']).toBe('10px');
  expect(vars).not.toHaveProperty('--radius-pill');
  expect(vars).not.toHaveProperty('--vr-brand');
  expect(vars).not.toHaveProperty('--vr-festive-gold');
});

test('fits arbitrary RGB colors into the ranges and keeps already valid colors', () => {
  for (let r = 0; r <= 255; r += 17) {
    for (let g = 0; g <= 255; g += 17) {
      for (let b = 0; b <= 255; b += 17) {
        const input = '#' + [r, g, b].map((channel) => channel.toString(16).padStart(2, '0')).join('');
        for (const range of [ACCENT_RANGE, BACKGROUND_RANGE, FULL_RANGE, ...Object.values(OVERRIDE_RANGES)]) {
          const color = fitColor(input, range);
          const { l, c } = toOklch(color);
          expect(l).toBeGreaterThanOrEqual(range.minLightness);
          expect(l).toBeLessThanOrEqual(range.maxLightness);
          expect(c).toBeLessThanOrEqual(range.maxChroma);
          expect(fitColor(color, range)).toBe(color);
        }
      }
    }
  }
  expect(fitColor('#66D5F7', ACCENT_RANGE)).toBe(ice.accent);
  expect(fitColor(GRAPHITE_BACKGROUND, BACKGROUND_RANGE)).toBe(GRAPHITE_BACKGROUND);
});

test('gamut mapping retains lightness and hue and tint uses the accent hue', () => {
  const chroma = maxChroma(0.75, 120);
  expect(chroma).toBeGreaterThan(0.17);
  expect(chroma).toBeLessThan(0.19);
  const mapped = toOklch(fromOklch(0.75, 0.4, 120));
  expect(mapped.l).toBeCloseTo(0.75, 2);
  expect(mapped.c).toBeCloseTo(chroma, 2);
  expect(mapped.h).toBeCloseTo(120, 0);
  expect(colorDistance(tintBackground(ice.accent), '#00121a')).toBeLessThan(0.005);
});

test('generated text and accents meet 4.5:1 contrast on graphite and tinted surfaces', () => {
  for (let hue = 0; hue < 360; hue += 15) {
    for (const l of [0.722, 0.8, 0.9, 1]) {
      for (const c of [0, 0.08, 0.4]) {
        const accent = fromOklch(l, c, hue);
        for (const background of [
          GRAPHITE_BACKGROUND,
          tintBackground(accent),
          fromOklch(0.219, 0.044, 140),
          fromOklch(0.219, 0.044, 275),
          fromOklch(0.121, 0.044, 30)
        ]) {
          const colors = themeColors({ ...ice, accent, background });
          const sample = accent + ' on ' + background;
          expect(contrast(colors.text, colors.surface3), sample).toBeGreaterThanOrEqual(4.5);
          expect(contrast(colors.text2, colors.surface3), sample).toBeGreaterThanOrEqual(4.5);
          expect(contrast(colors.ink, colors.accent), sample).toBeGreaterThanOrEqual(4.5);
          expect(contrast(colors.accent, colors.surface3), sample).toBeGreaterThanOrEqual(4.5);
        }
      }
    }
  }
});

/** Every eighth hue at both ends of a range, grey and as vivid as it gets. */
function extremes({ minLightness, maxLightness, maxChroma: chroma }: ColorRange): string[] {
  const colors: string[] = [];
  for (let hue = 0; hue < 360; hue += 8) {
    for (const l of [minLightness, maxLightness]) {
      for (const c of [0, chroma / 2, chroma]) {
        colors.push(fitColor(fromOklch(l, c, hue), { minLightness, maxLightness, maxChroma: chroma }));
      }
    }
  }
  return [...new Set(colors)];
}

/** The hardest pair to tell apart: contrast depends on luminance alone. */
function worstContrast(light: string[], dark: string[]): number {
  const darkest = Math.min(...light.map(luminance));
  const lightest = Math.max(...dark.map(luminance));
  return (darkest + 0.05) / (lightest + 0.05);
}

test('no colours set by hand make the interface unreadable', () => {
  const surfaces = (['bg', 'surface', 'surface2', 'surface3'] as const).flatMap((key) =>
    extremes(OVERRIDE_RANGES[key])
  );
  expect(worstContrast(extremes(OVERRIDE_RANGES.text), surfaces)).toBeGreaterThanOrEqual(7);
  for (const key of ['text2', 'speaking', 'online', 'warning'] as const) {
    expect(worstContrast(extremes(OVERRIDE_RANGES[key]), surfaces), key).toBeGreaterThanOrEqual(4.5);
  }
  expect(worstContrast(extremes(ACCENT_RANGE), extremes(OVERRIDE_RANGES.ink))).toBeGreaterThanOrEqual(4.5);
  expect(worstContrast(['#ffffff'], extremes(OVERRIDE_RANGES.danger))).toBeGreaterThanOrEqual(3);
});

test('a theme with colours out of range is painted with the nearest allowed ones', () => {
  const overrides = Object.fromEntries(
    THEME_COLOR_KEYS.map((key) => [key, OVERRIDE_RANGES[key].maxLightness < 0.7 ? '#ffffff' : '#000000'])
  );
  const colors = themeColors({ ...ice, overrides });
  for (const key of THEME_COLOR_KEYS) {
    const { l } = toOklch(colors[key]);
    expect(l, key).toBeGreaterThanOrEqual(OVERRIDE_RANGES[key].minLightness);
    expect(l, key).toBeLessThanOrEqual(OVERRIDE_RANGES[key].maxLightness);
  }
});

test('what a theme works out by itself is always within what can be picked', () => {
  for (let hue = 0; hue < 360; hue += 15) {
    for (const l of [0.121, 0.17, 0.219]) {
      const colors = themeColors({ ...ice, background: fromOklch(l, 0.044, hue) });
      for (const key of THEME_COLOR_KEYS) {
        // The default line is translucent white; its picker shows the colour it gives.
        if (key !== 'line') expect(fitColor(colors[key], OVERRIDE_RANGES[key]), key).toBe(colors[key]);
      }
    }
  }
});
