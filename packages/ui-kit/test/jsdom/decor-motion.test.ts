import { render } from '@testing-library/vue';
import { nextTick } from 'vue';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { Avatar, Button, Garland, LightTree, Snowfall } from '@voiceroom/ui-kit/components';
import { setDecorMotion, setDecorVisibilityReader } from '@voiceroom/ui-kit/decor-motion';

// jsdom runs no CSS animations, so an element gets stand-ins with the parts the pacer uses.
interface FakeAnimation {
  playState: string;
  currentTime: number | null;
  effect: { getTiming: () => { iterations: number } };
  pause: () => void;
}

const animations: FakeAnimation[] = [];

function fakeAnimation(iterations: number): FakeAnimation {
  const animation: FakeAnimation = {
    playState: 'running',
    currentTime: 100,
    effect: { getTiming: () => ({ iterations }) },
    pause: vi.fn(() => {
      animation.playState = 'paused';
    })
  };
  animations.push(animation);
  return animation;
}

function start(element: Element | null, ...started: FakeAnimation[]): void {
  if (!element) throw new Error('the animated element must render');
  Object.assign(element, { getAnimations: () => started });
  element.dispatchEvent(new Event('animationstart', { bubbles: true }));
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  // Ended animations let the shared timer stop before the fake clock goes away.
  vi.restoreAllMocks();
  for (const animation of animations.splice(0)) animation.playState = 'idle';
  vi.advanceTimersByTime(200);
  setDecorMotion(true);
  vi.restoreAllMocks();
  vi.useRealTimers();
});

test('an endless hat animation leaves the display rate and advances about 24 times a second', () => {
  const { container } = render(Avatar, { props: { name: 'Анна', hat: 'party' } });
  const sway = fakeAnimation(Infinity);
  start(container.querySelector('.ui-avatar-hat__img--sway'), sway);
  expect(sway.pause).toHaveBeenCalledOnce();

  const seen = new Set<number | null>();
  for (let ms = 0; ms < 1000; ms += 1) {
    vi.advanceTimersByTime(1);
    seen.add(sway.currentTime);
  }
  expect(seen.size).toBeGreaterThanOrEqual(23);
  expect(seen.size).toBeLessThanOrEqual(26);
  expect(sway.currentTime).toBeGreaterThan(1000);
  expect(sway.currentTime).toBeLessThanOrEqual(1100);
});

test('a highlighted button paces its border and leaves the spinner inside it smooth', () => {
  const { container } = render(Button, { props: { variant: 'highlight', busy: true }, slots: { default: 'Написать' } });
  const border = fakeAnimation(Infinity);
  const spin = fakeAnimation(Infinity);
  start(container.querySelector('.ui-spinner'), spin);
  start(container.querySelector('.ui-button--highlight'), border);

  expect(border.playState).toBe('paused');
  expect(spin.playState).toBe('running');
});

test('a hat that is put on once keeps its own smooth animation', () => {
  const { container } = render(Avatar, { props: { name: 'Анна', hat: 'santa', hatMotion: 'putOn' } });
  const drop = fakeAnimation(1);
  start(container.querySelector('.ui-avatar-hat__art'), drop);

  vi.advanceTimersByTime(1000);
  expect(drop.pause).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});

test('the shared timer stops once the animated elements are gone', () => {
  const { container } = render(Snowfall);
  const fall = fakeAnimation(Infinity);
  start(container.querySelector('.ui-snowfall__flake'), fall);
  expect(vi.getTimerCount()).toBe(1);

  fall.playState = 'idle';
  fall.currentTime = null;
  vi.advanceTimersByTime(200);
  expect(vi.getTimerCount()).toBe(0);
});

test('a hidden page does not move its decor and does not jump when it returns', () => {
  const { container } = render(Snowfall);
  const fall = fakeAnimation(Infinity);
  start(container.querySelector('.ui-snowfall__flake'), fall);
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);

  vi.advanceTimersByTime(5000);
  expect(fall.currentTime).toBe(100);

  hidden.mockReturnValue(false);
  vi.advanceTimersByTime(100);
  expect(fall.currentTime).toBeLessThan(400);
});

test('decor plays in an unfocused window and rests once the host says nobody can see it', () => {
  vi.spyOn(document, 'hasFocus').mockReturnValue(false);
  const { container } = render(Avatar, { props: { name: 'Анна', hat: 'party' } });
  const sway = fakeAnimation(Infinity);
  start(container.querySelector('.ui-avatar-hat__img--sway'), sway);
  vi.advanceTimersByTime(1000);
  const seen = sway.currentTime ?? 0;
  expect(seen).toBeGreaterThan(1000);

  // The desktop app: a game covers the window while the page still counts as visible.
  let visible = false;
  setDecorVisibilityReader(() => visible);
  vi.advanceTimersByTime(5000);
  expect(sway.currentTime).toBe(seen);

  visible = true;
  vi.advanceTimersByTime(100);
  expect(sway.currentTime).toBeGreaterThan(seen);
  expect(sway.currentTime).toBeLessThan(seen + 200);
  setDecorVisibilityReader(() => !document.hidden);
});

test('switching decor motion off stills every decoration on screen, and on brings it back', async () => {
  const hat = render(Avatar, { props: { name: 'Анна', hat: 'midnight' } }).container;
  const snow = render(Snowfall).container;
  const tree = render(LightTree).container;
  const garland = render(Garland, { props: { twinkle: true } }).container;
  const moving = () => [
    hat.querySelector('.ui-avatar-hat--loop, .ui-avatar-hat__img--sway') !== null,
    snow.querySelector('.ui-snowfall:not(.ui-snowfall--still)') !== null,
    tree.querySelector('.ui-light-tree--twinkle') !== null,
    garland.querySelector('.ui-garland--twinkle') !== null
  ];
  expect(moving()).toEqual([true, true, true, true]);

  setDecorMotion(false);
  await nextTick();
  expect(moving()).toEqual([false, false, false, false]);
  expect(hat.querySelector('.ui-avatar-hat--still')).not.toBeNull();

  setDecorMotion(true);
  await nextTick();
  expect(moving()).toEqual([true, true, true, true]);
});
