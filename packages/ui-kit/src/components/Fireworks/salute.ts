/** Everything the salute draws is worked out from the time alone, so a late viewer sees the same sky. */

/** Seconds after midnight, the place in shares of the box, the size and the colour of each burst. */
export const BURSTS: ReadonlyArray<readonly [at: number, x: number, y: number, size: number, color: FireworkColor]> = [
  [0.15, 0.16, 0.3, 1, 'amber'],
  [0.75, 0.85, 0.24, 0.9, 'red'],
  [1.5, 0.24, 0.17, 0.75, 'ice'],
  [2.1, 0.76, 0.36, 1, 'lime'],
  [3, 0.1, 0.42, 0.8, 'violet'],
  [3.5, 0.9, 0.16, 0.9, 'amber'],
  [4.3, 0.2, 0.26, 1.05, 'red'],
  [4.75, 0.8, 0.28, 1, 'ice'],
  [5.5, 0.13, 0.2, 0.8, 'lime'],
  [5.65, 0.87, 0.38, 0.85, 'violet'],
  [5.8, 0.27, 0.38, 0.7, 'amber']
];

export type FireworkColor = 'red' | 'amber' | 'ice' | 'lime' | 'violet';

export interface Spark {
  x: number;
  y: number;
  radius: number;
  alpha: number;
  color: FireworkColor;
}

const RISE_SECONDS = 0.7;
const LIFE_SECONDS = 1.6;
const SPARKS = 54;
/** A burst reaches this share of the smaller side of the box. */
const REACH = 0.24;
/** Every spark is drawn again where it was a moment ago, smaller and fainter. */
const TRAIL_SECONDS = 0.045;
const TRAIL = 4;

/** The first rocket leaves the ground before midnight, the last spark goes out after it. */
export const SALUTE_FROM = 0.15 - RISE_SECONDS;
export const SALUTE_TO = 5.8 + LIFE_SECONDS;

/** Scattered, but the same with every drawing. */
function scatter(index: number): number {
  const value = Math.sin(index * 127.1 + 11.7) * 43758.5453;
  return value - Math.floor(value);
}

/** The sparks in the air `time` seconds after midnight in a box of this size. */
export function sparksAt(time: number, width: number, height: number): Spark[] {
  const sparks: Spark[] = [];
  const unit = Math.min(width, height);
  BURSTS.forEach(([at, x, y, size, color], burst) => {
    const age = time - at;
    const [middleX, middleY] = [x * width, y * height];
    if (age < -RISE_SECONDS || age > LIFE_SECONDS) return;
    if (age < 0) {
      for (let step = 0; step < TRAIL; step += 1) {
        const left = Math.min(1, -(age - step * TRAIL_SECONDS) / RISE_SECONDS);
        sparks.push({
          x: middleX,
          y: middleY + (height - middleY) * left * left,
          radius: unit * 0.004 * (1 - step / TRAIL),
          alpha: 0.7 * (1 - step / TRAIL),
          color
        });
      }
      return;
    }
    for (let index = 0; index < SPARKS; index += 1) {
      const seed = burst * SPARKS + index;
      const angle = ((index + scatter(seed) * 0.8) / SPARKS) * 2 * Math.PI;
      // Two rings: every third spark flies less far.
      const reach = unit * REACH * size * (index % 3 ? 1 : 0.55) * (0.85 + scatter(seed + 0.5) * 0.15);
      const life = LIFE_SECONDS * (0.7 + scatter(seed + 0.25) * 0.3);
      for (let step = 0; step < TRAIL; step += 1) {
        const then = age - step * TRAIL_SECONDS;
        if (then < 0 || age > life) break;
        const flown = 1 - Math.exp(-3.2 * then);
        const fade = (1 - (age / life) ** 2) * (1 - step / TRAIL);
        sparks.push({
          x: middleX + Math.cos(angle) * reach * flown,
          y: middleY + Math.sin(angle) * reach * flown + unit * 0.045 * then * then,
          radius: unit * 0.005 * (1 - step / (TRAIL * 1.4)),
          alpha: fade,
          color
        });
      }
    }
  });
  return sparks;
}
