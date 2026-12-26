import { render } from '@testing-library/vue';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { Fireworks } from '@voiceroom/ui-kit/components';
import { setDecorMotion } from '@voiceroom/ui-kit/decor-motion';
import { BURSTS, SALUTE_FROM, strokesAt } from '../../src/components/Fireworks/salute';

let time = 0;
let lines = 0;
let cleared = 0;
const realContext = Object.getOwnPropertyDescriptor(HTMLCanvasElement.prototype, 'getContext');

beforeEach(() => {
  vi.useFakeTimers();
  time = -2;
  lines = 0;
  cleared = 0;
  // jsdom draws nothing; the test counts what would be drawn.
  Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', {
    configurable: true,
    value: () => ({
      setTransform: () => {},
      clearRect: () => (cleared += 1),
      beginPath: () => {},
      moveTo: () => {},
      lineTo: () => (lines += 1),
      stroke: () => {}
    })
  });
});
afterEach(() => {
  setDecorMotion(true);
  vi.useRealTimers();
  if (realContext) Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', realContext);
});

const elapsed = () => time;
function pass(seconds: number): void {
  for (let left = seconds; left > 0; left -= 0.1) {
    time += 0.1;
    vi.advanceTimersByTime(100);
  }
}

test('the salute waits for its first rocket, goes on until it is taken away, and stops then', () => {
  const view = render(Fireworks, { props: { elapsed } });
  expect(view.container.querySelector('canvas')?.getAttribute('aria-hidden')).toBe('true');
  pass(1);
  expect(cleared).toBe(0);
  pass(2);
  expect(lines).toBeGreaterThan(0);
  pass(60);
  lines = 0;
  pass(3);
  expect(lines).toBeGreaterThan(0);
  view.unmount();
  const done = cleared;
  pass(2);
  expect(cleared).toBe(done);
});

test('someone who sees the greeting late finds the salute at that second', () => {
  time = 3.1;
  render(Fireworks, { props: { elapsed } });
  expect(lines).toBe(strokesAt(3.1, 0, 0).reduce((sum, { points }) => sum + points.length / 4, 0));
});

test('decor that stands still has no salute', () => {
  setDecorMotion(false);
  render(Fireworks, { props: { elapsed } });
  pass(4);
  expect(cleared).toBe(0);
});

test('a burst opens on its second at its place and burns out', () => {
  expect(strokesAt(SALUTE_FROM - 0.01, 900, 600)).toEqual([]);
  const [first] = BURSTS;
  if (!first) throw new Error('no bursts');
  const [at, x, y, , color] = first;
  /** How far from its middle the light of the first burst gets. */
  const spread = (time: number): number => {
    const own = strokesAt(time, 900, 600).filter((stroke) => stroke.color === color);
    const reached = own.flatMap(({ points }) =>
      points.flatMap((value, index) =>
        index % 2 ? [] : [Math.hypot(value - x * 900, (points[index + 1] ?? 0) - y * 600)]
      )
    );
    return Math.max(...reached);
  };
  expect(spread(at + 0.001)).toBeLessThan(2);
  expect(spread(at + 0.5)).toBeGreaterThan(80);
  expect(strokesAt(at + 0.5, 900, 600).every(({ alpha }) => alpha > 0 && alpha <= 1)).toBe(true);
});
