import { render, waitFor } from '@testing-library/vue';
import { afterEach, expect, test, vi } from 'vitest';
import { Garland, LightTree, MascotIcon, Snowfall } from '@voiceroom/ui-kit/components';
import { garlandShape } from '../../src/components/Garland/garland-shape';
import garlandCss from '../../src/styles/components/_garland.scss?inline';
import lightTreeCss from '../../src/styles/components/_light-tree.scss?inline';
import snowfallCss from '../../src/styles/components/_snowfall.scss?inline';

// What the stylesheet does for a user who asks for reduced motion: the rules inside
// `@media (prefers-reduced-motion: reduce)` that switch an animation off.
function stilledUnderReducedMotion(css: string): string[] {
  const style = document.createElement('style');
  style.textContent = css;
  document.head.append(style);
  try {
    const stilled: string[] = [];
    for (const rule of Array.from(style.sheet?.cssRules ?? [])) {
      if (!(rule instanceof CSSMediaRule) || !rule.conditionText.includes('prefers-reduced-motion')) continue;
      for (const inner of Array.from(rule.cssRules)) {
        if (inner instanceof CSSStyleRule && inner.style.getPropertyValue('animation') === 'none') {
          stilled.push(...inner.selectorText.split(',').map((selector) => selector.trim()));
        }
      }
    }
    return stilled;
  } finally {
    style.remove();
  }
}

const wireOf = (container: Element) => container.querySelector('.ui-garland__wire')?.getAttribute('d');

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

test('a garland is decorative, hangs a bulb on every swag and is still by default', async () => {
  vi.spyOn(SVGElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 240, 28));
  const { container } = render(Garland);
  const svg = container.querySelector('svg');

  expect(svg?.getAttribute('aria-hidden')).toBe('true');
  await waitFor(() => expect(container.querySelectorAll('.ui-garland__bulb')).toHaveLength(6));
  expect(svg?.classList.contains('ui-garland--twinkle')).toBe(false);
});

test('a garland seed repeats the bulbs and leaves the wire fixed', async () => {
  vi.spyOn(SVGElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 240, 28));
  const first = render(Garland, { props: { seed: 7 } });
  const same = render(Garland, { props: { seed: 7 } });
  const other = render(Garland, { props: { seed: 11 } });

  const bulbs = (container: Element) =>
    [...container.querySelectorAll('.ui-garland__bulb')].map((bulb) => bulb.outerHTML);
  await waitFor(() => expect(bulbs(other.container)).toHaveLength(6));
  expect(wireOf(first.container)).toBe(wireOf(other.container));
  expect(bulbs(first.container)).toEqual(bulbs(same.container));
  expect(bulbs(first.container)).not.toEqual(bulbs(other.container));
});

test('resizing redraws the wire with whole swags for the new width', async () => {
  let resize: ((width: number) => void) | undefined;
  const disconnect = vi.fn();
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(notify: (entries: { contentRect: DOMRect }[]) => void) {
        resize = (width) => notify([{ contentRect: new DOMRect(0, 0, width, 28) }]);
      }

      observe() {}
      disconnect = disconnect;
    }
  );
  const view = render(Garland);
  const { container } = view;
  resize?.(48);
  await waitFor(() => expect(wireOf(container)).toBe(garlandShape(7, 48).wire));
  expect(container.querySelectorAll('.ui-garland__bulb')).toHaveLength(1);

  resize?.(242.5);
  await waitFor(() => expect(wireOf(container)).toBe(garlandShape(7, 242.5).wire));
  expect(container.querySelectorAll('.ui-garland__bulb')).toHaveLength(6);
  view.unmount();
  expect(disconnect).toHaveBeenCalledOnce();
});

test.each([
  [48, 976],
  [48, 1392],
  [240, 150],
  [286.5, 1153.5]
])('a %i px garland meets its %i px neighbour with the same horizontal tangent', (leftWidth, rightWidth) => {
  const left = garlandShape(7, leftWidth).wire;
  const right = garlandShape(11, rightWidth).wire;
  const [, , leftControlX, leftControlY, endX, endY] = left.split('C').at(-1)?.trim().split(' ').map(Number) ?? [];
  const [startX, startY, rightControlX, rightControlY] = right.slice(1).replace(' C', ' ').split(' ').map(Number);

  expect(startX).toBe(0);
  expect([endX, endY]).toEqual([leftWidth, startY]);
  expect(leftControlX).toBeLessThan(leftWidth);
  expect(rightControlX).toBeGreaterThan(0);
  expect(leftControlY).toBe(endY);
  expect(rightControlY).toBe(startY);
});

test('a garland twinkles only when asked, and reduced motion stills the twinkle', () => {
  const { container } = render(Garland, { props: { twinkle: true } });

  expect(container.querySelector('svg')?.classList.contains('ui-garland--twinkle')).toBe(true);
  expect(stilledUnderReducedMotion(garlandCss)).toContain('.ui-garland--twinkle .ui-garland__lit');
});

test('snowfall is decorative and drops the requested number of dots plus the crystals', () => {
  const { container } = render(Snowfall, { props: { count: 12 } });

  expect(container.firstElementChild?.getAttribute('aria-hidden')).toBe('true');
  const gust = container.querySelector('.ui-snowfall__gust');
  const dots = Array.from(gust?.querySelectorAll<HTMLElement>('.ui-snowfall__flake') ?? []);
  expect(dots).toHaveLength(12);
  expect(new Set(dots.map((dot) => dot.style.getPropertyValue('--sway-duration'))).size).toBeGreaterThan(1);
  expect(new Set(dots.map((dot) => dot.style.getPropertyValue('--duration'))).size).toBeGreaterThan(1);
  expect(gust?.querySelectorAll('.ui-snowfall__crystal .ui-snowfall__spin')).toHaveLength(5);
});

test('snowfall can drop crystals and reduced motion stops every flake', () => {
  const { container } = render(Snowfall, { props: { crystals: false } });

  expect(container.querySelectorAll('.ui-snowfall__crystal')).toHaveLength(0);
  expect(stilledUnderReducedMotion(snowfallCss)).toEqual(
    expect.arrayContaining(['.ui-snowfall__flake', '.ui-snowfall__crystal', '.ui-snowfall__spin', '.ui-snowfall__gust'])
  );
});

test('the light tree is decorative, scales with its size and keeps the drift optional', () => {
  const view = render(LightTree, { props: { size: 110 } });
  const svg = view.container.querySelector('svg');

  expect(svg?.getAttribute('aria-hidden')).toBe('true');
  expect(svg?.getAttribute('width')).toBe('110');
  expect(svg?.getAttribute('height')).toBe('140');
  expect(view.container.querySelector('.ui-light-tree__drift')).not.toBeNull();
  expect(svg?.querySelector('ellipse')).toBeNull();

  const bare = render(LightTree, { props: { drift: false } });
  expect(bare.container.querySelector('.ui-light-tree__drift')).toBeNull();
  expect(svg?.querySelectorAll('path')).toHaveLength(bare.container.querySelectorAll('svg path').length + 1);
});

test('the light tree twinkles by default and reduced motion stills the lights', () => {
  const { container } = render(LightTree);

  expect(container.querySelector('svg')?.classList.contains('ui-light-tree--twinkle')).toBe(true);
  expect(container.querySelectorAll('.ui-light-tree__twinkle').length).toBeGreaterThan(0);
  expect(container.querySelector('.ui-light-tree__star-rays')).not.toBeNull();
  expect(stilledUnderReducedMotion(lightTreeCss)).toEqual(
    expect.arrayContaining([
      '.ui-light-tree--twinkle .ui-light-tree__twinkle',
      '.ui-light-tree--twinkle .ui-light-tree__star-glow',
      '.ui-light-tree--twinkle .ui-light-tree__star-rays'
    ])
  );

  const still = render(LightTree, { props: { twinkle: false } });
  expect(still.container.querySelector('svg')?.classList.contains('ui-light-tree--twinkle')).toBe(false);
});

test('a festive mascot wears the hat; the plain one and the scare variant do not', () => {
  const festive = render(MascotIcon, { props: { variant: 'still', festive: true } });
  const plain = render(MascotIcon, { props: { variant: 'still' } });
  const scare = render(MascotIcon, { props: { variant: 'scare', festive: true } });

  expect(festive.container.querySelector('.ui-mascot-icon__hat')).not.toBeNull();
  expect(festive.container.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');
  expect(plain.container.querySelector('.ui-mascot-icon__hat')).toBeNull();
  expect(scare.container.querySelector('.ui-mascot-icon__hat')).toBeNull();
});
