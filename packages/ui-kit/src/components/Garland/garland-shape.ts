export const GARLAND_HEIGHT = 28;
/** Drawn once for this width; the SVG clips to its container, so any screen up to 4K is covered. */
export const GARLAND_REACH = 3840;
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

/** An uneven wire of swags with a bulb on each one, deterministic for a seed. */
export function garlandShape(seed: number): GarlandShape {
  let state = (seed * 2654435761) % 4294967296;
  const rnd = () => {
    state = (state * 1664525 + 1013904223) % 4294967296;
    return state / 4294967296;
  };
  let x = -8;
  let y = 1 + rnd() * 2;
  let last = -1;
  let wire = `M${x} ${y.toFixed(1)}`;
  const bulbs: GarlandBulb[] = [];
  while (x < GARLAND_REACH + 8) {
    const len = 24 + rnd() * 30;
    const sag = 3 + rnd() * 9;
    const x1 = x + len;
    const y1 = 1 + rnd() * 2.5;
    const cx = x + len * (0.35 + rnd() * 0.3);
    const cy = (y + y1) / 2 + sag * 2;
    wire += ` Q${cx.toFixed(1)} ${cy.toFixed(1)} ${x1.toFixed(1)} ${y1.toFixed(1)}`;
    const t = 0.3 + rnd() * 0.4;
    const u = 1 - t;
    const bx = u * u * x + 2 * u * t * cx + t * t * x1;
    const by = u * u * y + 2 * u * t * cy + t * t * y1;
    const dx = 2 * u * (cx - x) + 2 * t * (x1 - cx);
    const dy = 2 * u * (cy - y) + 2 * t * (y1 - cy);
    const rotation = (Math.atan2(dy, dx) * 90) / Math.PI + (rnd() - 0.5) * 28;
    let colour = Math.floor(rnd() * GARLAND_COLOURS.length);
    if (colour === last) colour = (colour + 1 + Math.floor(rnd() * 3)) % GARLAND_COLOURS.length;
    last = colour;
    bulbs.push({
      transform: `translate(${bx.toFixed(1)} ${(by - 0.5).toFixed(1)}) rotate(${rotation.toFixed(1)}) scale(${(0.8 + rnd() * 0.4).toFixed(2)})`,
      colour: GARLAND_COLOURS[colour] ?? 'red',
      glow: rnd() < 0.4,
      duration: 2.4 + rnd() * 2,
      delay: -rnd() * 4
    });
    x = x1;
    y = y1;
  }
  return { wire, bulbs };
}
