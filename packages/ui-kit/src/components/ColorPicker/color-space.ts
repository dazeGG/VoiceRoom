// The picker's surface: a hue plus a position in the saturation/lightness area
// of one range. Saturation is the share of the chroma the range and the screen
// allow at that lightness, so every position is a colour of the range.
import { fitColor, fromOklch, maxChroma, toOklch, type ColorRange } from '../../theme-colors';

export interface Spot {
  /** Degrees, 0–360. */
  hue: number;
  /** 0–1, left to right. */
  saturation: number;
  /** 0–1, bottom to top. */
  lightness: number;
}

/** Below this chroma a colour is grey or white and says nothing about the hue. */
const GREY_CHROMA = 0.002;

export const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

const chromaLimit = (lightness: number, hue: number, range: ColorRange) =>
  Math.min(range.maxChroma, maxChroma(lightness, hue));

export function colorAt({ hue, saturation, lightness }: Spot, range: ColorRange): string {
  const l = range.minLightness + (range.maxLightness - range.minLightness) * lightness;
  return fitColor(fromOklch(l, saturation * chromaLimit(l, hue, range), hue), range);
}

export function spotOf(hex: string, range: ColorRange, previousHue: number): Spot {
  const { l, c, h } = toOklch(hex);
  const span = range.maxLightness - range.minLightness;
  const lightness = clamp(l, range.minLightness, range.maxLightness);
  const limit = chromaLimit(lightness, h, range);
  return {
    hue: c < GREY_CHROMA ? previousHue : h,
    saturation: c < GREY_CHROMA || limit < GREY_CHROMA ? 0 : clamp(c / limit, 0, 1),
    lightness: span > 0 ? (lightness - range.minLightness) / span : 0
  };
}

const WIDTH = 32;
const HEIGHT = 20;
const pictures = new Map<string, string>();

/** A small bitmap of the area; the browser stretches it smoothly. */
export function areaPicture(hue: number, range: ColorRange): string {
  const key = `${hue}:${range.minLightness}:${range.maxLightness}:${range.maxChroma}`;
  const cached = pictures.get(key);
  if (cached) return cached;

  const row = WIDTH * 3;
  const size = 54 + row * HEIGHT;
  const bytes = new Uint8Array(size);
  const view = new DataView(bytes.buffer);
  bytes.set([0x42, 0x4d]);
  view.setUint32(2, size, true);
  view.setUint32(10, 54, true);
  view.setUint32(14, 40, true);
  view.setInt32(18, WIDTH, true);
  view.setInt32(22, HEIGHT, true);
  view.setUint16(26, 1, true);
  view.setUint16(28, 24, true);
  view.setUint32(34, row * HEIGHT, true);
  // A bitmap stores its bottom row first, which is the darkest one.
  for (let y = 0; y < HEIGHT; y++) {
    for (let x = 0; x < WIDTH; x++) {
      const hex = colorAt({ hue, saturation: x / (WIDTH - 1), lightness: y / (HEIGHT - 1) }, range);
      const rgb = Number.parseInt(hex.slice(1), 16);
      bytes.set([rgb & 255, (rgb >> 8) & 255, rgb >> 16], 54 + y * row + x * 3);
    }
  }
  const picture = `data:image/bmp;base64,${btoa(String.fromCharCode(...bytes))}`;
  pictures.set(key, picture);
  return picture;
}
