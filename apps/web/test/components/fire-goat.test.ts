// The Fire Goat keeps to the clock: its clips follow each other, and the year changes without a video too.

import { fireEvent, render } from '@testing-library/vue';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import FireGoat from '@/shared/components/FireGoat.vue';
import { GOAT_CHEER_ENDS, GOAT_CUE_SECONDS, GOAT_INTRO_SECONDS, GOAT_REST_ENDS } from '@/shared/season/goat-assets';

const play = vi.fn(() => Promise.reject(new Error('no video')));

beforeEach(() => {
  vi.useFakeTimers();
  play.mockReset();
  play.mockImplementation(() => Promise.reject(new Error('no video')));
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(play);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const picture = (container: Element) => container.querySelector('img')?.getAttribute('src') ?? '';

test('a video that fails to load leaves 2026 until the cue, then shows 2027', async () => {
  const start = Date.now() + 1000;
  const { container } = render(FireGoat, { props: { offset: () => (Date.now() - start) / 1000 } });
  await vi.advanceTimersByTimeAsync(1000);
  expect(play).toHaveBeenCalledOnce();
  expect(picture(container)).toContain('goat-2026');
  await vi.advanceTimersByTimeAsync(GOAT_CUE_SECONDS * 1000 - 100);
  expect(picture(container)).toContain('goat-2026');
  await vi.advanceTimersByTimeAsync(101);
  expect(picture(container)).toContain('goat-2027');
});

test('a video that fails with no moment to wait for shows 2027 at once', async () => {
  const { container } = render(FireGoat);
  await vi.advanceTimersByTimeAsync(0);
  expect(picture(container)).toContain('goat-2027');
});

test('a video still loading when the seven is in place gives way to 2027', async () => {
  play.mockImplementation(() => new Promise<never>(() => {}));
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
  const start = Date.now();
  const { container } = render(FireGoat, { props: { offset: () => (Date.now() - start) / 1000 } });
  await vi.advanceTimersByTimeAsync(GOAT_INTRO_SECONDS * 1000 - 100);
  expect(picture(container)).toContain('goat-2026');
  await vi.advanceTimersByTimeAsync(101);
  expect(picture(container)).toContain('goat-2027');
});

test('the goat jumps until the song ends, lowers its hooves and then goes on by itself', async () => {
  const started: string[] = [];
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(function (this: HTMLMediaElement) {
    started.push(this.dataset.clip ?? '');
    return Promise.resolve();
  });
  const start = Date.now();
  let skipped = 0;
  const { container } = render(FireGoat, { props: { offset: () => (Date.now() - start) / 1000 + skipped } });
  const clip = (name: string) => {
    const element = container.querySelector(`[data-clip="${name}"]`);
    if (!(element instanceof HTMLVideoElement)) throw new Error('no clip');
    return element;
  };
  /** The clip runs to its end, which comes `late` seconds after the moment it was due. */
  const end = async (name: string, at: number, late = 0.05) => {
    await fireEvent(clip(name), new Event('playing'));
    skipped = at + late - (Date.now() - start) / 1000;
    await fireEvent(clip(name), new Event('ended'));
  };
  await end('intro', GOAT_INTRO_SECONDS);
  expect(started).toEqual(['intro', 'cheer']);
  // What it lost on the change of clips it makes up for within the jump.
  expect(clip('cheer').currentTime).toBe(0);
  expect(clip('cheer').playbackRate).toBeGreaterThan(1);
  await end('cheer', GOAT_INTRO_SECONDS + 1.4);
  expect(started.at(-1)).toBe('cheer');
  await end('cheer', GOAT_CHEER_ENDS);
  expect(started.at(-1)).toBe('rest');
  await end('rest', GOAT_REST_ENDS);
  expect(started).toEqual(['intro', 'cheer', 'cheer', 'rest', 'loop']);
});

test('who comes in the middle of the joy sees the jump of that second', async () => {
  play.mockImplementation(() => new Promise<never>(() => {}));
  const { container } = render(FireGoat, { props: { offset: () => GOAT_INTRO_SECONDS + 1.4 * 3 + 0.7 } });
  await vi.advanceTimersByTimeAsync(0);
  expect(play).toHaveBeenCalledOnce();
  const cheer = container.querySelector('[data-clip="cheer"]');
  expect(cheer instanceof HTMLVideoElement && cheer.currentTime).toBeCloseTo(0.7, 2);
});
