// The Fire Goat when its video cannot play: the year still changes on the cue.

import { render } from '@testing-library/vue';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import FireGoat from '@/shared/components/FireGoat.vue';
import { GOAT_CUE_SECONDS } from '@/shared/season/goat-assets';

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

test('a video still loading at the cue gives way to 2027', async () => {
  play.mockImplementation(() => new Promise<never>(() => {}));
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
  const start = Date.now();
  const { container } = render(FireGoat, { props: { offset: () => (Date.now() - start) / 1000 } });
  await vi.advanceTimersByTimeAsync(GOAT_CUE_SECONDS * 1000 - 100);
  expect(picture(container)).toContain('goat-2026');
  await vi.advanceTimersByTimeAsync(101);
  expect(picture(container)).toContain('goat-2027');
});
