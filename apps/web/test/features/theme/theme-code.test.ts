import { expect, test } from 'vitest';
import {
  ACCENT_RANGE,
  BACKGROUND_RANGE,
  OVERRIDE_RANGES,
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
  [{ ...ice, overrides: { line: '#445566', warning: '#ffe02a' } }, 'VR-2HBCN-CVAZE-30D1W-418HA-PDZZ0-58']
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
      if ((random() >>> 16) % 3 === 0) seed.overrides[key] = fitColor(color(), OVERRIDE_RANGES[key]);
    }
    expect(decodeTheme(encodeTheme(seed))).toEqual({ ok: true, seed });
  }
});

test('fits every imported color into its range', () => {
  const outside: ThemeSeed = { accent: '#222222', background: '#ff0000', radius: 0, overrides: { text: '#000000' } };
  expect(decodeTheme(encodeTheme(outside))).toEqual({
    ok: true,
    seed: {
      ...outside,
      accent: fitColor(outside.accent, ACCENT_RANGE),
      background: fitColor(outside.background, BACKGROUND_RANGE),
      overrides: { text: fitColor('#000000', OVERRIDE_RANGES.text) }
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

/** A well-formed code of a later version with `length` symbols. */
function newerCode(length: number): string {
  const alphabet = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
  const body = Array.from({ length: length - 4 }, (_, index) => (index * 7) % 32);
  const bits = '0010' + body.map((value) => value.toString(2).padStart(5, '0')).join('');
  let crc = 0xffff;
  for (const bit of bits) {
    const feedback = (crc >>> 15) ^ Number(bit);
    crc = (crc << 1) & 0xffff;
    if (feedback) crc ^= 0x1021;
  }
  const header = (2 << 16) | crc;
  const symbols = [15, 10, 5, 0].map((shift) => (header >>> shift) & 31).concat(body);
  return 'VR' + symbols.map((value) => alphabet.charAt(value)).join('');
}

test.each([15, 75, 76, 150])('recognises a newer code of %i symbols, written in groups', (length) => {
  const plain = newerCode(length);
  const groups = plain.slice(2).match(/.{1,5}/g) ?? [];
  for (const code of [plain, 'vr - ' + groups.join(' - ').toLowerCase(), 'VR\n' + groups.join('\n')]) {
    expect(matchThemeCode('тема ' + code + ' вот'), code).toEqual({
      code,
      result: { ok: false, reason: 'newer' }
    });
  }
});

test('looks past the word VR in prose but gives up after eight things that could be codes', () => {
  const code = encodeTheme(ice);
  const junk = 'VR-ZZZZZ-ZZZZZ-ZZZZZ. ';
  expect(findThemeCode('VR, VR и ещё раз VR шлем. '.repeat(40) + code)).toBe(code);
  expect(findThemeCode(junk.repeat(7) + code)).toBe(code);
  expect(findThemeCode(junk.repeat(8) + code)).toBeNull();
});

// The bound is far above what a linear search needs and far below the seconds a
// search that decodes every possible end of every prefix takes.
test.each([
  ['repeated prefixes', 'v r '.repeat(1000)],
  ['glued prefixes', 'vr-'.repeat(1333)],
  ['prefixes over lines', 'VR\n'.repeat(1333)],
  ['prefixes of a newer version', 'vr zzzz '.repeat(500)],
  ['one long run of symbols', 'VR' + 'Z'.repeat(3998)],
  ['single symbols', 'VR ' + 'z '.repeat(2000)],
  ['separators after a letter', 'v' + ' -'.repeat(2000)],
  ['separators between symbols', ('VR' + ' '.repeat(8) + 'Z'.repeat(20)).repeat(134)],
  ['a run of the letters themselves', 'vr'.repeat(2000)]
])('searches hostile text quickly: %s', (_name, text) => {
  const started = performance.now();
  for (let round = 0; round < 5; round++) expect(matchThemeCode(text.slice(0, 4000))).toBeNull();
  expect(performance.now() - started).toBeLessThan(500);
});
