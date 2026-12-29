/** Everything the salute draws is worked out from the time alone, so a late viewer sees the same sky. */

export type FireworkColor = 'red' | 'amber' | 'ice' | 'lime' | 'violet' | 'white';
type Burst = readonly [at: number, x: number, y: number, size: number, color: FireworkColor];

/** Seconds after midnight, the place in shares of the box, the size and the colour of each burst. */
export const BURSTS: readonly Burst[] = [
  [0, 0.16, 0.3, 1.05, 'amber'],
  [0, 0.85, 0.27, 1, 'red'],
  [0.7, 0.27, 0.17, 0.75, 'ice'],
  [1.05, 0.73, 0.36, 0.8, 'lime'],
  [1.4, 0.1, 0.42, 0.9, 'violet'],
  [1.75, 0.9, 0.18, 0.9, 'amber'],
  [2.1, 0.22, 0.26, 0.8, 'red'],
  [2.45, 0.78, 0.3, 0.75, 'ice'],
  [2.8, 0.14, 0.28, 1.1, 'lime'],
  [2.8, 0.86, 0.3, 1.1, 'amber']
];

/** Lines of one colour and width: `points` holds x1, y1, x2, y2 of each. */
export interface Stroke {
  points: number[];
  width: number;
  alpha: number;
  color: FireworkColor;
}

const RISE_SECONDS = 0.7;
const LIFE_SECONDS = 1.9;
const SPARKS = 72;
/** A burst reaches this share of the smaller side of the box. */
const REACH = 0.27;
/** The light a spark leaves behind, drawn in pieces that fade towards its end. */
const TAIL_SECONDS = 0.42;
const TAIL = 6;
/** Sparks burn out in turns, not all at once. */
const TURNS = 3;

/** The first rockets leave the ground before midnight. */
export const SALUTE_FROM = -RISE_SECONDS;

/** After the volley of `BURSTS` a calmer salute goes on for as long as someone looks, a bar of the song apart. */
const CALM_FROM = 4.2;
const CALM_STEP = 1.4;
const CALM_COLORS: readonly FireworkColor[] = ['violet', 'amber', 'red', 'lime', 'ice'];

/** Scattered, but the same with every drawing. */
function scatter(index: number): number {
  const value = Math.sin(index * 127.1 + 11.7) * 43758.5453;
  return value - Math.floor(value);
}

/** A burst of the calm part: the sides take turns. */
function calmBurst(turn: number): Burst {
  return [
    CALM_FROM + turn * CALM_STEP + Math.floor(scatter(turn + 0.3) * 3) * 0.35,
    (turn % 2 ? 0.74 : 0.08) + 0.18 * scatter(turn + 0.6),
    0.16 + 0.24 * scatter(turn + 0.7),
    0.75 + 0.35 * scatter(turn + 0.8),
    CALM_COLORS[turn % CALM_COLORS.length] ?? 'amber'
  ];
}

/** Every burst that can be in the air at `time`, with its number. */
function burstsAt(time: number): Array<[number, Burst]> {
  const bursts: Array<[number, Burst]> = [...BURSTS.entries()];
  const last = Math.floor((time + RISE_SECONDS - CALM_FROM) / CALM_STEP);
  const first = Math.max(0, Math.floor((time - LIFE_SECONDS - CALM_FROM) / CALM_STEP) - 1);
  for (let turn = first; turn <= last; turn += 1) bursts.push([BURSTS.length + turn, calmBurst(turn)]);
  return bursts;
}

/** The lines in the air `time` seconds after midnight in a box of this size. */
export function strokesAt(time: number, width: number, height: number): Stroke[] {
  const strokes: Stroke[] = [];
  const unit = Math.min(width, height);
  const piece = TAIL_SECONDS / TAIL;

  function rocket(age: number, x: number, y: number, color: FireworkColor): void {
    const lean = (x < width / 2 ? 0.05 : -0.05) * width;
    for (let step = 0; step < TAIL; step += 1) {
      const point = (at: number): [number, number] => {
        const left = Math.min(1, -at / RISE_SECONDS);
        return [x + lean * left, y + (height - y) * left * left];
      };
      strokes.push({
        points: [...point(age - step * 0.03), ...point(age - (step + 1) * 0.03)],
        width: unit * 0.005 * (1 - step / TAIL / 2),
        alpha: 0.9 * (1 - step / TAIL),
        color
      });
    }
  }

  function burst(number: number, age: number, x: number, y: number, size: number, color: FireworkColor): void {
    const flight = Array.from({ length: SPARKS }, (_, index) => {
      // Spread evenly over a ball that is seen from the side.
      const depth = ((index + 0.5) / SPARKS) * 2 - 1;
      const angle = index * 2.39996 + number;
      const reach =
        unit * REACH * size * Math.sqrt(1 - depth * depth) * (0.88 + 0.12 * scatter(number * SPARKS + index));
      return [Math.cos(angle) * reach, Math.sin(angle) * reach] as const;
    });
    const lines = (turn: number, from: number, to: number): number[] => {
      const [near, far] = [1 - Math.exp(-3.2 * from), 1 - Math.exp(-3.2 * to)];
      const [low, high] = [unit * 0.05 * from * from, unit * 0.05 * to * to];
      return flight.flatMap(([dx, dy], index) =>
        index % TURNS === turn ? [x + dx * near, y + dy * near + low, x + dx * far, y + dy * far + high] : []
      );
    };
    for (let turn = 0; turn < TURNS; turn += 1) {
      const life = LIFE_SECONDS * (0.76 + 0.12 * turn);
      if (age > life) continue;
      const fade = 1 - (age / life) ** 2;
      for (let step = 0; step < TAIL; step += 1) {
        const from = age - step * piece;
        if (from <= 0) break;
        strokes.push({
          points: lines(turn, from, Math.max(0, from - piece)),
          width: unit * 0.0042 * (1 - (0.65 * step) / TAIL),
          alpha: fade * (1 - step / TAIL) ** 1.3,
          color
        });
      }
      // The first moment is white hot.
      if (age < 0.4 && age > 0) {
        const points = lines(turn, age, Math.max(0, age - piece));
        strokes.push({ points, width: unit * 0.005, alpha: 0.9 * (1 - age / 0.4), color: 'white' });
      }
    }
  }

  for (const [number, [at, x, y, size, color]] of burstsAt(time)) {
    const age = time - at;
    if (age < -RISE_SECONDS || age > LIFE_SECONDS) continue;
    if (age < 0) rocket(age, x * width, y * height, color);
    else burst(number, age, x * width, y * height, size, color);
  }
  return strokes;
}
