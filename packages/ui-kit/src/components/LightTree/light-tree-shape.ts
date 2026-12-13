export type LightTone = 'warm' | 'gold' | 'volt';

export interface BackLight {
  x: string;
  y: string;
  r: string;
  tone: LightTone;
}

export interface FrontLight extends BackLight {
  glow: string;
  twinkle: boolean;
  duration: string;
  delay: string;
}

export interface LightTreeShape {
  wire: string;
  back: BackLight[];
  front: FrontLight[];
}

const CENTER = 110;
const TOP = 36;
const HEIGHT = 204;
const RADIUS = 84;
const TURNS = 5.5;
const STEPS = 120;

/** Two light spirals winding down a cone; lights on the far side of the cone sit behind the drift and glow. */
export function lightTreeShape(): LightTreeShape {
  const back: BackLight[] = [];
  const front: FrontLight[] = [];
  let wire = '';
  [0, Math.PI].forEach((phase, strand) => {
    for (let i = 0; i <= STEPS; i++) {
      const t = Math.sqrt(i / STEPS);
      const angle = TURNS * 2 * Math.PI * t + phase;
      const r = RADIUS * t;
      const x = CENTER + r * Math.cos(angle);
      const depth = Math.sin(angle);
      const y = TOP + HEIGHT * t + r * 0.14 * depth;
      wire += `${i === 0 ? 'M' : 'L'}${x.toFixed(1)} ${y.toFixed(1)} `;
      if (i < 3 || i % 2) continue;
      const tone: LightTone = strand === 0 ? (i % 14 === 0 ? 'volt' : 'warm') : 'gold';
      if (depth < -0.15) {
        back.push({ x: x.toFixed(1), y: y.toFixed(1), r: (0.9 + t * 0.6).toFixed(2), tone });
      } else {
        front.push({
          x: x.toFixed(1),
          y: y.toFixed(1),
          r: (1.3 + t * 1.1 + depth * 0.4).toFixed(2),
          tone,
          glow: (3.5 + t * 3).toFixed(1),
          twinkle: i % 6 === 0,
          duration: `${(2.2 + (i % 5) * 0.35).toFixed(2)}s`,
          delay: `-${((i * 0.37) % 3).toFixed(2)}s`
        });
      }
    }
  });
  return { wire: wire.trim(), back, front };
}
