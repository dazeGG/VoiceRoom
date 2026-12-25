import { render } from '@testing-library/vue';
import { expect, test } from 'vitest';
import { Avatar, AvatarStack } from '@voiceroom/ui-kit/components';
import { HAT_ART, HAT_PLACEMENT } from '../../src/components/AvatarHat/hat-art';
import avatarHatCss from '../../src/styles/components/_avatar-hat.scss?inline';

// The rules inside `@media (prefers-reduced-motion: reduce)` that switch an animation off.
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

const layer = (container: Element) => container.querySelector('.ui-avatar-hat');

test('an avatar without a hat draws no hat layer', () => {
  const { container } = render(Avatar, { props: { name: 'Анна' } });

  expect(layer(container)).toBeNull();
});

test('an avatar with a hat draws its art as a decorative layer', () => {
  const { container } = render(Avatar, { props: { name: 'Анна', hat: 'santa' } });
  const hat = layer(container);

  expect(hat?.getAttribute('aria-hidden')).toBe('true');
  expect(hat?.getAttribute('data-hat')).toBe('santa');
  expect(hat?.querySelector('img')?.getAttribute('src')).toBe(HAT_ART.santa);
  expect(hat?.querySelector('img')?.getAttribute('alt')).toBe('');
});

test('each hat is placed by the canvas constants, in avatar diameters', () => {
  for (const hat of ['santa', 'knit', 'party', 'antlers', 'midnight'] as const) {
    const { container } = render(Avatar, { props: { name: 'Анна', hat } });
    const art = container.querySelector<HTMLElement>('.ui-avatar-hat__art');
    const placement = HAT_PLACEMENT[hat];

    expect(art?.style.getPropertyValue('--hat-left')).toBe(String(placement.left));
    expect(art?.style.getPropertyValue('--hat-top')).toBe(String(placement.top));
    expect(art?.style.getPropertyValue('--hat-width')).toBe(String(placement.w));
    expect(art?.style.getPropertyValue('--hat-origin')).toMatch(/^[0-9.]+% [0-9.]+%$/);
    // The hat rises above the head by 0.27 to 0.40 of the avatar.
    expect(placement.top).toBeLessThanOrEqual(-0.27);
    expect(placement.top).toBeGreaterThanOrEqual(-0.41);
  }
});

test('an earned hat loops on its own and a free one stays still until a motion is asked for', () => {
  const earned = render(Avatar, { props: { name: 'Анна', hat: 'party' } });
  expect(layer(earned.container)?.classList.contains('ui-avatar-hat--loop')).toBe(true);
  expect(earned.container.querySelector('.ui-avatar-hat__img--sway')).not.toBeNull();

  const free = render(Avatar, { props: { name: 'Анна', hat: 'santa' } });
  expect(layer(free.container)?.classList.contains('ui-avatar-hat--still')).toBe(true);

  const held = render(Avatar, { props: { name: 'Анна', hat: 'party', hatMotion: 'still' } });
  expect(layer(held.container)?.classList.contains('ui-avatar-hat--still')).toBe(true);
  expect(held.container.querySelector('.ui-avatar-hat__img--sway')).toBeNull();

  const putOn = render(Avatar, { props: { name: 'Анна', hat: 'party', hatMotion: 'putOn' } });
  expect(layer(putOn.container)?.classList.contains('ui-avatar-hat--putOn')).toBe(true);
  expect(putOn.container.querySelector('.ui-avatar-hat__img--sway')).toBeNull();
});

test('the party hat sways and drops confetti in a loop', () => {
  const { container } = render(Avatar, { props: { name: 'Анна', hat: 'party', hatMotion: 'loop' } });

  expect(layer(container)?.classList.contains('ui-avatar-hat--loop')).toBe(true);
  expect(container.querySelector('.ui-avatar-hat__img--sway')).not.toBeNull();
  expect(container.querySelectorAll('.ui-avatar-hat__confetto')).toHaveLength(4);
});

test('the antlers glow their bulbs in a loop and never sway', () => {
  const { container } = render(Avatar, { props: { name: 'Анна', hat: 'antlers', hatMotion: 'loop' } });

  expect(container.querySelectorAll('.ui-avatar-hat__bulb')).toHaveLength(8);
  expect(container.querySelector('.ui-avatar-hat__img--sway')).toBeNull();
});

test('the midnight hat sways under seven stars in the accent colours and gold', () => {
  const { container } = render(Avatar, { props: { name: 'Анна', hat: 'midnight', hatMotion: 'loop' } });
  const tones = Array.from(container.querySelectorAll('.ui-avatar-hat__star'), (star) =>
    Array.from(star.classList).find((name) => name.startsWith('ui-avatar-hat__tone--'))
  );

  expect(container.querySelector('.ui-avatar-hat__img--sway')).not.toBeNull();
  expect(tones).toHaveLength(7);
  expect(new Set(tones)).toEqual(
    new Set([
      'ui-avatar-hat__tone--volt',
      'ui-avatar-hat__tone--ice',
      'ui-avatar-hat__tone--coral',
      'ui-avatar-hat__tone--gold'
    ])
  );
});

test('the plain hats have no effects of their own', () => {
  for (const hat of ['santa', 'knit'] as const) {
    const { container } = render(Avatar, { props: { name: 'Анна', hat, hatMotion: 'loop' } });

    expect(container.querySelector('.ui-avatar-hat__fx')?.children).toHaveLength(0);
    expect(container.querySelector('.ui-avatar-hat__img--sway')).toBeNull();
  }
});

test('another hat replaces the layer so the put-on plays again', async () => {
  const view = render(Avatar, { props: { name: 'Анна', hat: 'santa', hatMotion: 'putOn' } });
  const first = layer(view.container);

  await view.rerender({ hat: 'knit' });

  expect(layer(view.container)).not.toBe(first);
  expect(layer(view.container)?.getAttribute('data-hat')).toBe('knit');

  await view.rerender({ hat: null });
  expect(layer(view.container)).toBeNull();
});

test('reduced motion stills the put-on and every loop', () => {
  expect(stilledUnderReducedMotion(avatarHatCss)).toEqual(
    expect.arrayContaining([
      '.ui-avatar-hat--putOn .ui-avatar-hat__art',
      '.ui-avatar-hat--putOn .ui-avatar-hat__fx',
      '.ui-avatar-hat--loop .ui-avatar-hat__img--sway',
      '.ui-avatar-hat--loop .ui-avatar-hat__star',
      '.ui-avatar-hat--loop .ui-avatar-hat__confetto',
      '.ui-avatar-hat--loop .ui-avatar-hat__bulb'
    ])
  );
});

test('a stack shows the hat of the person who wears one', () => {
  const items = [
    { id: 'a', label: 'Аня', initials: 'А', background: 'var(--vr-surface-3)', hat: 'knit' as const },
    { id: 'b', label: 'Олег', initials: 'О', background: 'var(--vr-surface-3)' }
  ];
  const { container } = render(AvatarStack, { props: { items } });

  expect(container.querySelectorAll('.ui-avatar-hat')).toHaveLength(1);
  expect(container.querySelector('.ui-avatar-hat')?.getAttribute('data-hat')).toBe('knit');
});

test('the ghost is the faded red hat: decorative, still and never swaying', () => {
  const { container } = render(Avatar, { props: { name: 'Гоша', hat: 'ghost', hatMotion: 'loop' } });
  const hat = layer(container);

  expect(hat?.getAttribute('aria-hidden')).toBe('true');
  expect(hat?.getAttribute('data-hat')).toBe('ghost');
  expect(hat?.classList.contains('ui-avatar-hat--ghost')).toBe(true);
  expect(hat?.classList.contains('ui-avatar-hat--loop')).toBe(false);
  expect(hat?.querySelector('img')?.getAttribute('src')).toBe(HAT_ART.santa);
  expect(hat?.querySelector('.ui-avatar-hat__img--sway')).toBeNull();
});

test('the midnight ghost is the faded «Новогодняя ночь», without its stars or sway', () => {
  const { container } = render(Avatar, { props: { name: 'Гоша', hat: 'ghost-midnight', hatMotion: 'loop' } });
  const hat = layer(container);

  expect(hat?.getAttribute('data-hat')).toBe('ghost-midnight');
  expect(hat?.classList.contains('ui-avatar-hat--ghost')).toBe(true);
  expect(hat?.classList.contains('ui-avatar-hat--still')).toBe(true);
  expect(hat?.querySelector('img')?.getAttribute('src')).toBe(HAT_ART.midnight);
  expect(hat?.querySelector('.ui-avatar-hat__star')).toBeNull();
});
