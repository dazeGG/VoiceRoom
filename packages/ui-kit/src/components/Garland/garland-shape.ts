const SWAG_WIDTH = 40;
const ANCHOR_Y = 2;
const SAG = 8;
export const GARLAND_COLOURS = ['red', 'amber', 'ice', 'lime', 'violet'] as const;

export interface GarlandBulb {
  transform: string;
  colour: (typeof GARLAND_COLOURS)[number];
  glow: boolean;
  /** Pulse timing for the twinkle mode, in seconds. */
  duration: number;
  delay: number;
}

export interface GarlandShape {
  wire: string;
  bulbs: GarlandBulb[];
}

/** Keep the same sag and horizontal tangents at the anchors at any width. */
export function garlandShape(seed: number, width: number): GarlandShape {
  if (width <= 0) return { wire: '', bulbs: [] };
  let state = (seed * 2654435761) >>> 0;
  const rnd = () => {
    state = (state * 1664525 + 1013904223) % 4294967296;
    return state / 4294967296;
  };
  const count = Math.max(1, Math.round(width / SWAG_WIDTH));
  const step = width / count;
  const bottomY = ANCHOR_Y + SAG;
  const handle = step / 6;
  let last = -1;
  let wire = `M0 ${ANCHOR_Y}`;
  const bulbs: GarlandBulb[] = [];
  for (let index = 0; index < count; index += 1) {
    const midpoint = step * (index + 0.5);
    const start = step * index;
    const end = index === count - 1 ? width : step * (index + 1);
    wire += ` C${(start + handle).toFixed(3)} ${ANCHOR_Y} ${(midpoint - handle).toFixed(3)} ${bottomY} ${midpoint.toFixed(3)} ${bottomY}`;
    wire += ` C${(midpoint + handle).toFixed(3)} ${bottomY} ${(end - handle).toFixed(3)} ${ANCHOR_Y} ${end.toFixed(3)} ${ANCHOR_Y}`;
    const rotation = (rnd() - 0.5) * 28;
    let colour = Math.floor(rnd() * GARLAND_COLOURS.length);
    if (colour === last) colour = (colour + 1 + Math.floor(rnd() * 3)) % GARLAND_COLOURS.length;
    last = colour;
    bulbs.push({
      transform: `translate(${midpoint.toFixed(3)} ${bottomY - 0.5}) rotate(${rotation.toFixed(1)}) scale(${(0.8 + rnd() * 0.4).toFixed(2)})`,
      colour: GARLAND_COLOURS[colour] ?? 'red',
      glow: rnd() < 0.4,
      duration: 2.4 + rnd() * 2,
      delay: -rnd() * 4
    });
  }
  return { wire, bulbs };
}
