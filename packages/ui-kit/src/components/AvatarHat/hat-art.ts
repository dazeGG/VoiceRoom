import type { HatId } from '@voiceroom/shared/contracts/hats';

import antlers from '../../assets/hats/antlers.webp';
import knit from '../../assets/hats/knit.webp';
import midnight from '../../assets/hats/midnight.webp';
import party from '../../assets/hats/party.webp';
import santa from '../../assets/hats/santa.webp';

// Everything below is in avatar diameters, measured on the design canvas
// (AvatarHat) so each brim lies on the head and the face stays clear.
export interface HatPlacement {
  /** Art width. */
  w: number;
  /** Art left edge from the avatar's left edge. */
  left: number;
  /** Art top edge from the avatar's top edge; negative means above it. */
  top: number;
  /** Art height over its width, from the file. */
  aspect: number;
  /** Where the brim meets the head: the pivot of the sway and of the landing. */
  brim: number;
}

export const HAT_PLACEMENT: Record<HatId, HatPlacement> = {
  santa: { w: 1.19, left: 0.029, top: -0.3898, aspect: 0.5806, brim: 0.2 },
  knit: { w: 0.9633, left: 0.0192, top: -0.3219, aspect: 0.6167, brim: 0.22 },
  party: { w: 0.9408, left: 0.0296, top: -0.4027, aspect: 0.7194, brim: 0.2 },
  antlers: { w: 0.9695, left: 0.0112, top: -0.3454, aspect: 0.5917, brim: 0.02 },
  midnight: { w: 0.9224, left: 0.0396, top: -0.3538, aspect: 0.5719, brim: 0.12 }
};

/** The pivot of the sway and landing as a percent of the art box, so the hat needs no pixel size of its avatar. */
export function hatOrigin(placement: HatPlacement): { x: number; y: number } {
  return {
    x: ((0.5 - placement.left) / placement.w) * 100,
    y: ((placement.brim - placement.top) / (placement.w * placement.aspect)) * 100
  };
}

export const HAT_ART: Record<HatId, string> = { santa, knit, party, antlers, midnight };

/** Hats that sway in `loop`. The antlers stay still: their bulbs are drawn apart and must line up with the art. */
export const SWAYING_HATS: readonly HatId[] = ['party', 'midnight'];

export type FxTone = 'coral' | 'gold' | 'ice' | 'volt';

/** The antler bulbs: x and y in avatar diameters, and their colour. */
export const ANTLER_BULBS: ReadonlyArray<readonly [x: number, y: number, tone: FxTone]> = [
  [0.0454, -0.2163, 'coral'],
  [0.1487, -0.1754, 'gold'],
  [0.1893, -0.1118, 'ice'],
  [0.1701, -0.0125, 'volt'],
  [0.9464, -0.223, 'coral'],
  [0.844, -0.18, 'gold'],
  [0.804, -0.1157, 'ice'],
  [0.8253, -0.0168, 'volt']
];

/** The stars of the midnight hat: centre in percent of the avatar, radius, colour and loop offset. */
export const MIDNIGHT_STARS: ReadonlyArray<{ x: number; y: number; r: number; tone: FxTone; delay: number }> = [
  { x: 50, y: -50, r: 7, tone: 'volt', delay: 0 },
  { x: -2, y: -18, r: 5.5, tone: 'ice', delay: -0.7 },
  { x: 103, y: -6, r: 5.5, tone: 'coral', delay: -1.2 },
  { x: 16, y: -38, r: 2.6, tone: 'gold', delay: -0.4 },
  { x: 84, y: -40, r: 2.8, tone: 'gold', delay: -1.5 },
  { x: -10, y: 10, r: 2.2, tone: 'gold', delay: -0.9 },
  { x: 110, y: 14, r: 2.2, tone: 'gold', delay: -1.1 }
];

/** The confetti of the party hat: top-left corner in percent of the avatar, size, colour and loop offset. */
export const PARTY_CONFETTI: ReadonlyArray<{
  x: number;
  y: number;
  w: number;
  h: number;
  tone: FxTone;
  delay: number;
}> = [
  { x: 2, y: -24, w: 5, h: 3, tone: 'ice', delay: 0 },
  { x: 95, y: -28, w: 5, h: 3, tone: 'coral', delay: -0.8 },
  { x: 16, y: -46, w: 4, h: 4, tone: 'volt', delay: -1.5 },
  { x: 80, y: -48, w: 4, h: 3, tone: 'gold', delay: -0.4 }
];

/** A four-point star with softly pinched sides, as the canvas draws it. */
export function starPath(cx: number, cy: number, r: number): string {
  const k = 0.12;
  const f = (v: number) => v.toFixed(1);
  return `M${f(cx)} ${f(cy - r)} Q${f(cx + k * r)} ${f(cy - k * r)} ${f(cx + r)} ${f(cy)} Q${f(cx + k * r)} ${f(cy + k * r)} ${f(cx)} ${f(cy + r)} Q${f(cx - k * r)} ${f(cy + k * r)} ${f(cx - r)} ${f(cy)} Q${f(cx - k * r)} ${f(cy - k * r)} ${f(cx)} ${f(cy - r)} Z`;
}
