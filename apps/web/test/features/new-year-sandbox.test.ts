// The dev-only sandbox of the New Year greeting: its timeline, the scenarios its frames live
// through, the line under each frame, and that its routes exist in a dev build only.

import { afterEach, expect, test, vi } from 'vitest';
import { createMemoryHistory } from 'vue-router';
import { createPinia, setActivePinia } from 'pinia';
import { useCallPageStore } from '@voiceroom/call/engine/core/call-page.store';
import { createFakeMedia } from '@/dev/new-year/fake-media';
import { emptyHats } from '@/dev/new-year/frame-env';
import { createWorld } from '@/dev/new-year/world';
import { describeView, type FrameSnapshot } from '@/dev/new-year/describe';
import {
  CAST,
  castScenario,
  hatMoment,
  joinMoment,
  momentsUpTo,
  readScenario,
  scenarioQuery
} from '@/dev/new-year/scenario';
import {
  HOUR,
  JUMPS,
  MINUTE,
  SECOND,
  frameTime,
  momentAt,
  momentOf,
  newYearAtFor,
  sliderOf,
  wallClock
} from '@/dev/new-year/time';
import { newYearMidnight } from '@/shared/season/midnight';
import { freshImport } from '../helpers/fresh-module';

afterEach(() => vi.unstubAllEnvs());

test('each person reads their own wall clock at the same moment', () => {
  expect(wallClock(-10 * SECOND, 'moscow')).toBe('31 декабря, 23:59:50');
  expect(wallClock(-10 * SECOND, 'kaliningrad')).toBe('31 декабря, 22:59:50');
  expect(wallClock(-10 * SECOND, 'yekaterinburg')).toBe('1 января, 01:59:50');
  expect(frameTime(HOUR, 'kaliningrad')).toBe(newYearMidnight());
  // In Алина's frame her own midnight is this machine's, and Вера's comes an hour later.
  expect(newYearAtFor('moscow', 'moscow')).toBe(newYearMidnight());
  expect(newYearAtFor('kaliningrad', 'moscow')).toBe(newYearMidnight() + HOUR);
});

test('the scrubber goes there and back, and a paused clock stands still', () => {
  for (const { t } of JUMPS) expect(Math.abs(momentAt(sliderOf(t)) - t)).toBeLessThan(2 * MINUTE);
  const clock = { at: -MINUTE, anchor: 1000, speed: 10, playing: true, seek: 0 };
  expect(momentOf(clock, 2000)).toBe(-50 * SECOND);
  expect(momentOf({ ...clock, playing: false }, 2000)).toBe(-MINUTE);
});

test('a frame lives through midnight before it shows a later moment', () => {
  const [alina, , , vera] = CAST.map(castScenario);
  if (!alina || !vera) throw new Error('cast');
  expect(momentsUpTo(alina, 30 * SECOND)).toEqual(expect.arrayContaining([-10 * SECOND, 0, 7 * SECOND, 30 * SECOND]));
  expect(momentsUpTo(vera, 30 * SECOND)).toEqual([30 * SECOND]);
  expect(hatMoment(alina)).toBe(40 * SECOND);
  expect(hatMoment(vera)).toBe(HOUR + 40 * SECOND);
  expect(joinMoment(vera, 'dima')).toBe(20 * MINUTE);
});

test('a scenario survives its address, and nonsense falls back', () => {
  const scenario = readScenario(new URLSearchParams('who=guest&device=phone&call=chat&hat=never&motion=reduced'));
  expect(readScenario(new URLSearchParams(scenarioQuery(scenario)))).toEqual(scenario);
  expect(readScenario(new URLSearchParams('device=toaster&call=x'))).toMatchObject({
    device: 'desktop',
    call: 'voice'
  });
});

test('the line under a frame says why the greeting is a strip', () => {
  const view: FrameSnapshot = {
    joined: true,
    phase: 'greeting',
    layout: 'strip',
    reason: 'midnight',
    hat: 'waiting',
    countdown: '',
    secondsLeft: 0,
    past: true,
    cameras: true,
    screen: false,
    phoneChat: false,
    phone: false,
    still: false
  };
  expect(describeView(view)).toContain('потому что включены камеры');
  expect(describeView({ ...view, joined: false })).toContain('Ещё не в голосе');
});

test('the sandbox opens in a dev build and is unknown in production', async () => {
  for (const dev of [true, false]) {
    vi.stubEnv('DEV', dev);
    const { createAppRouter } = await freshImport(() => import('@/router'));
    const router = createAppRouter(createMemoryHistory());
    for (const path of ['/dev/new-year', '/dev/new-year/frame']) {
      expect(router.resolve(path).matched[0]?.path === path).toBe(dev);
    }
  }
});

test('a frame opens its room with the summary hidden, as the call engine does, so the tiles keep their size', () => {
  setActivePinia(createPinia());
  const [alina] = CAST.map(castScenario);
  if (!alina) throw new Error('cast');
  const own = { at: 0, anchor: 0, speed: 1, playing: false, seek: 0 };
  const env = { scenario: alina, zone: 'moscow' as const, clock: () => own, replayAt: null, hats: emptyHats() };
  createWorld(env, createFakeMedia()).open();
  expect(useCallPageStore()).toMatchObject({ screen: 'room', stageSummary: 'hidden' });
});
