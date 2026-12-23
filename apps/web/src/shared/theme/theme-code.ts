import {
  ACCENT_RANGE,
  BACKGROUND_RANGE,
  THEME_COLOR_KEYS,
  fitColor,
  type ThemeSeed
} from '@voiceroom/ui-kit/theme-colors';

const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const VERSION = 1;
const HEADER_BITS = 20;
const BASE_BODY_BITS = 53;
const OVERRIDE_COLOR_BITS = 24;
const MIN_CHARS = Math.ceil((HEADER_BITS + BASE_BODY_BITS) / 5);
const MAX_CHARS = Math.ceil((HEADER_BITS + BASE_BODY_BITS + THEME_COLOR_KEYS.length * (1 + OVERRIDE_COLOR_BITS)) / 5);
// A newer format may carry more than this one; its checksum still covers all of it.
const NEWER_MAX_CHARS = MAX_CHARS * 2;
// A chat message is someone else's text, so the search in it is bounded.
const MAX_SEPARATORS = 8;
const MAX_CANDIDATES = 8;
const bits = (value: number, width: number) => value.toString(2).padStart(width, '0');
const number = (binary: string) => Number.parseInt(binary, 2);
const rgbBits = (hex: string) => bits(Number.parseInt(hex.slice(1), 16), 24);
const hexColor = (binary: string) => '#' + number(binary).toString(16).padStart(6, '0');

const CRC_START = 0xffff;

/** CRC-16/CCITT-FALSE, continued over the low `width` bits of `value`. */
function crcStep(crc: number, value: number, width: number): number {
  for (let bit = width - 1; bit >= 0; bit--) {
    const feedback = ((crc >>> 15) ^ (value >>> bit)) & 1;
    crc = (crc << 1) & 0xffff;
    if (feedback) crc ^= 0x1021;
  }
  return crc;
}

/** The checksum of the bits, zero padding included. */
function checksum(binary: string): string {
  let crc = CRC_START;
  for (const bit of binary) crc = crcStep(crc, Number(bit), 1);
  return bits(crc, 16);
}

/** The typed letters as the alphabet spells them. */
const spelled = (text: string) => text.toUpperCase().replace(/O/g, '0').replace(/[IL]/g, '1');

export function encodeTheme(seed: ThemeSeed): string {
  const mask = THEME_COLOR_KEYS.map((key) => (seed.overrides[key] === undefined ? '0' : '1')).join('');
  const overrides = THEME_COLOR_KEYS.flatMap((key) => {
    const color = seed.overrides[key];
    return color === undefined ? [] : [rgbBits(color)];
  });
  let body = bits(seed.radius, 4) + (overrides.length ? '1' : '0') + rgbBits(seed.accent) + rgbBits(seed.background);
  if (overrides.length) body += mask + overrides.join('');
  body = body.padEnd(Math.ceil((HEADER_BITS + body.length) / 5) * 5 - HEADER_BITS, '0');
  const version = bits(VERSION, 4);
  const groups = (version + checksum(version + body) + body).match(/.{5}/g) ?? [];
  const encoded = groups.map((group) => ALPHABET.charAt(number(group))).join('');
  return 'VR-' + (encoded.match(/.{1,5}/g) ?? []).join('-');
}

type ThemeDecodeResult = { ok: true; seed: ThemeSeed } | { ok: false; reason: 'invalid' | 'newer' };

export function decodeTheme(text: string): ThemeDecodeResult {
  const raw = spelled(text.replace(/[\s-]/g, '').replace(/^vr/i, ''));
  const invalid = { ok: false, reason: 'invalid' } as const;
  if (raw.length < MIN_CHARS || raw.length > NEWER_MAX_CHARS) return invalid;
  let binary = '';
  for (const char of raw) {
    const value = ALPHABET.indexOf(char);
    if (value === -1) return invalid;
    binary += bits(value, 5);
  }
  const version = binary.slice(0, 4);
  const body = binary.slice(HEADER_BITS);
  if (checksum(version + body) !== binary.slice(4, HEADER_BITS)) return invalid;
  if (number(version) > VERSION) return { ok: false, reason: 'newer' };
  if (number(version) !== VERSION || raw.length > MAX_CHARS) return invalid;

  const hasOverrides = body[4] === '1';
  const mask = hasOverrides ? body.slice(BASE_BODY_BITS, BASE_BODY_BITS + THEME_COLOR_KEYS.length) : '';
  const keys = THEME_COLOR_KEYS.filter((_, index) => mask[index] === '1');
  if (hasOverrides && keys.length === 0) return invalid;
  let offset = BASE_BODY_BITS + mask.length;
  const payloadEnd = offset + keys.length * OVERRIDE_COLOR_BITS;
  if (body.length !== Math.ceil((HEADER_BITS + payloadEnd) / 5) * 5 - HEADER_BITS || /1/.test(body.slice(payloadEnd)))
    return invalid;

  const overrides: ThemeSeed['overrides'] = {};
  for (const key of keys) {
    overrides[key] = hexColor(body.slice(offset, offset + OVERRIDE_COLOR_BITS));
    offset += OVERRIDE_COLOR_BITS;
  }
  return {
    ok: true,
    seed: {
      radius: number(body.slice(0, 4)),
      accent: fitColor(hexColor(body.slice(5, 29)), ACCENT_RANGE),
      background: fitColor(hexColor(body.slice(29, BASE_BODY_BITS)), BACKGROUND_RANGE),
      overrides
    }
  };
}

export interface ThemeCodeMatch {
  /** The code as written in the text. */
  code: string;
  result: { ok: true; seed: ThemeSeed } | { ok: false; reason: 'newer' };
}

/**
 * Reads the symbols after a prefix once, carrying the checksum along, so trying
 * an end of the code costs a comparison and only a matching one is decoded.
 */
function codeAt(text: string, from: number, start: number): { length: number; match?: ThemeCodeMatch } {
  const symbol = new RegExp(`[\\s-]{0,${MAX_SEPARATORS}}([\\da-z])`, 'iy');
  symbol.lastIndex = start;
  // The first four symbols: the version and the checksum of everything else.
  let header = 0;
  let version = 0;
  let crc = CRC_START;
  let length = 0;
  while (length < NEWER_MAX_CHARS) {
    const char = symbol.exec(text)?.[1];
    const value = char === undefined ? -1 : ALPHABET.indexOf(spelled(char));
    if (value === -1) break;
    length++;
    if (length <= 4) {
      header = header * 32 + value;
      if (length < 4) continue;
      version = header >>> 16;
      if (version < VERSION) break;
      crc = crcStep(CRC_START, version, 4);
      continue;
    }
    crc = crcStep(crc, value, 5);
    if (length < MIN_CHARS || crc !== (header & 0xffff)) continue;
    // Whitespace can separate two groups or end the code, so every word end is tried.
    const end = symbol.lastIndex;
    if (/^[\da-z]|^-[\da-z]/i.test(text.slice(end, end + 2))) continue;
    const code = text.slice(from, end);
    if (version > VERSION) return { length, match: { code, result: { ok: false, reason: 'newer' } } };
    if (length > MAX_CHARS) continue;
    const result = decodeTheme(code);
    if (result.ok) return { length, match: { code, result } };
  }
  return { length };
}

function* themeCodes(text: string): Generator<ThemeCodeMatch> {
  // Require a prefix in prose.
  let candidates = 0;
  for (const prefix of text.matchAll(new RegExp(`(?<![\\da-z])V[\\s-]{0,${MAX_SEPARATORS}}R`, 'gi'))) {
    const { length, match } = codeAt(text, prefix.index, prefix.index + prefix[0].length);
    if (match) yield match;
    // A prefix with too little after it costs next to nothing and does not count.
    if (length >= MIN_CHARS && ++candidates === MAX_CANDIDATES) return;
  }
}

/** The first well-formed code: a readable one, or one made by a newer version. */
export function matchThemeCode(text: string): ThemeCodeMatch | null {
  for (const match of themeCodes(text)) return match;
  return null;
}

/** The first code this version can read. */
export function findThemeCode(text: string): string | null {
  for (const { code, result } of themeCodes(text)) if (result.ok) return code;
  return null;
}
