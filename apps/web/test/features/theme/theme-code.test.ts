import { expect, test } from 'vitest';
import {
  ACCENT_RANGE,
  BACKGROUND_RANGE,
  THEME_COLOR_KEYS,
  fitColor,
  type ThemeSeed
} from '@voiceroom/ui-kit/theme-colors';
import { decodeTheme, encodeTheme, findThemeCode, matchThemeCode } from '@/shared/theme/theme-code';

const ice: ThemeSeed = { accent: '#66d5f7', background: '#0c0d0f', radius: 10, overrides: {} };
const sunset: ThemeSeed = { accent: '#ff9e6d', background: '#1d1222', radius: 14, overrides: {} };

test.each([
  [ice, 'VR-2S32M-CVAZE-30D1W'],
  [sunset, 'VR-21K5W-ZYF6T-78J48'],
  [{ ...ice, overrides: { line: '#cfd4e0', warning: '#ffe02a' } }, 'VR-3GY5N-CVAZE-30D1W-41SZA-E1ZZ0-58']
] as const)('agrees with the reference theme code', (seed, code) => {
  expect(encodeTheme(seed)).toBe(code);
  expect(decodeTheme(code)).toEqual({ ok: true, seed });
});

test('reads mixed case, separators and Crockford aliases', () => {
  expect(decodeTheme(' vR - 2s32m cVaZe-3oDlw ')).toEqual({ ok: true, seed: ice });
  expect(decodeTheme('2s32mcVAZE30diw')).toEqual({ ok: true, seed: ice });
});

test('round-trips 1000 reproducible seeds and sparse override masks', () => {
  let state = 0x55cc1234;
  const random = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state;
  };
  const color = () => '#' + (random() >>> 8).toString(16).padStart(6, '0');
  for (let index = 0; index < 1000; index++) {
    const seed: ThemeSeed = {
      accent: fitColor(color(), ACCENT_RANGE),
      background: fitColor(color(), BACKGROUND_RANGE),
      radius: random() >>> 28,
      overrides: {}
    };
    for (const key of THEME_COLOR_KEYS) {
      if ((random() >>> 16) % 3 === 0) seed.overrides[key] = color();
    }
    expect(decodeTheme(encodeTheme(seed))).toEqual({ ok: true, seed });
  }
});

test('fits imported accent and background but preserves full-range overrides', () => {
  const outside: ThemeSeed = { accent: '#222222', background: '#ff0000', radius: 0, overrides: { text: '#000000' } };
  expect(decodeTheme(encodeTheme(outside))).toEqual({
    ok: true,
    seed: {
      ...outside,
      accent: fitColor(outside.accent, ACCENT_RANGE),
      background: fitColor(outside.background, BACKGROUND_RANGE)
    }
  });
});

test('rejects every single-symbol substitution in a code with overrides', () => {
  const raw = '3GY5NCVAZE30D1W41SZAE1ZZ058';
  for (let index = 0; index < raw.length; index++) {
    for (const char of '0123456789ABCDEFGHJKMNPQRSTVWXYZ') {
      if (char === raw[index]) continue;
      const typo = raw.slice(0, index) + char + raw.slice(index + 1);
      expect(decodeTheme('VR-' + typo)).toEqual({ ok: false, reason: 'invalid' });
    }
  }
  expect(decodeTheme('VR-' + raw.slice(0, -1))).toEqual({ ok: false, reason: 'invalid' });
  expect(decodeTheme('VR-2S32M-CVAZE-30D1U')).toEqual({ ok: false, reason: 'invalid' });
});

test('distinguishes a newer version from a corrupted or unsupported code', () => {
  expect(decodeTheme('VR-5228M-CVAZE-30D1W')).toEqual({ ok: false, reason: 'newer' });
  expect(decodeTheme('VR-5228M-CVAZE-30D1X')).toEqual({ ok: false, reason: 'invalid' });
  expect(decodeTheme('VR-1KWVM-CVAZE-30D1W')).toEqual({ ok: false, reason: 'invalid' });
});

test('finds the first valid prefixed code in prose', () => {
  const code = 'vr 2s32m-cvaze-3odlw';
  expect(findThemeCode('Try VR-00000-00000-00000 or ' + code + ' with a tinted background.')).toBe(code);
  expect(findThemeCode('(' + encodeTheme(sunset) + ')')).toBe(encodeTheme(sunset));
  expect(findThemeCode('Try VR2S32MCVAZE30D1W.')).toBe('VR2S32MCVAZE30D1W');
  expect(findThemeCode('Try v-r 2S32MCVAZE30D1W.')).toBe('v-r 2S32MCVAZE30D1W');
  expect(findThemeCode('xVR-2S32M-CVAZE-30D1W')).toBeNull();
  expect(findThemeCode('VR-2S32M-CVAZE-30D1W-G')).toBeNull();
  expect(findThemeCode('2S32M-CVAZE-30D1W')).toBeNull();
});

test('matching tells a readable code from a well-formed newer one, and a typo is neither', () => {
  const newer = 'VR-5228M-CVAZE-30D1W';
  expect(matchThemeCode('тема ' + newer + ' ок')).toEqual({ code: newer, result: { ok: false, reason: 'newer' } });
  expect(findThemeCode('тема ' + newer)).toBeNull();
  expect(matchThemeCode('VR-5228M-CVAZE-30D1X')).toBeNull();
  expect(matchThemeCode('VR-2S32M-CVAZE-30D1X')).toBeNull();
  expect(matchThemeCode('обычный текст про VR шлем')).toBeNull();

  // The first well-formed code wins; finding still skips to one that reads.
  const readable = 'VR-2S32M-CVAZE-30D1W';
  expect(matchThemeCode(newer + ' и ' + readable)?.code).toBe(newer);
  expect(findThemeCode(newer + ' и ' + readable)).toBe(readable);
  expect(matchThemeCode(readable + ' и ' + newer)?.result.ok).toBe(true);
});
