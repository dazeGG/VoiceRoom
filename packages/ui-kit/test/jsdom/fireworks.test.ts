import { render } from '@testing-library/vue';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { Fireworks } from '@voiceroom/ui-kit/components';
import { setDecorMotion } from '@voiceroom/ui-kit/decor-motion';
import { BURSTS, SALUTE_FROM, sparksAt } from '../../src/components/Fireworks/salute';

let time = 0;
let arcs = 0;
let cleared = 0;
const realContext = Object.getOwnPropertyDescriptor(HTMLCanvasElement.prototype, 'getContext');

beforeEach(() => {
  vi.useFakeTimers();
  time = -2;
  arcs = 0;
  cleared = 0;
  // jsdom draws nothing; the test counts what would be drawn.
  Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', {
    configurable: true,
    value: () => ({
      setTransform: () => {},
      clearRect: () => (cleared += 1),
      beginPath: () => {},
      arc: () => (arcs += 1),
      fill: () => {}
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
  expect(arcs).toBeGreaterThan(0);
  pass(60);
  arcs = 0;
  pass(3);
  expect(arcs).toBeGreaterThan(0);
  view.unmount();
  const done = cleared;
  pass(2);
  expect(cleared).toBe(done);
});

test('someone who sees the greeting late finds the salute at that second', () => {
  time = 3.1;
  render(Fireworks, { props: { elapsed } });
  expect(arcs).toBe(sparksAt(3.1, 0, 0).length);
});

test('decor that stands still has no salute', () => {
  setDecorMotion(false);
  render(Fireworks, { props: { elapsed } });
  pass(4);
  expect(cleared).toBe(0);
});

test('a burst opens on its second at its place and burns out', () => {
  expect(sparksAt(SALUTE_FROM - 0.01, 900, 600)).toEqual([]);
  const [first] = BURSTS;
  if (!first) throw new Error('no bursts');
  const [at, x, y] = first;
  for (const spark of sparksAt(at, 900, 600).filter(({ color }) => color === 'amber')) {
    expect(Math.hypot(spark.x - x * 900, spark.y - y * 600)).toBeLessThan(1);
  }
  const open = sparksAt(at + 0.5, 900, 600).filter(({ color }) => color === 'amber');
  expect(Math.max(...open.map((spark) => Math.hypot(spark.x - x * 900, spark.y - y * 600)))).toBeGreaterThan(80);
  expect(sparksAt(at + 2, 900, 600).some(({ color }) => color === 'amber')).toBe(false);
});
