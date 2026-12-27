// A camera's <video> outlives the place that shows it: another place in the same
// update takes the same, still playing element, and one nobody takes is thrown away.

import { render } from '@testing-library/vue';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { defineComponent, h, nextTick, shallowReactive } from 'vue';
import { CameraVideo } from '@voiceroom/call/views';
import {
  FakeStream,
  logVideos,
  parkedVideos,
  removeSourceLog,
  type VideoLog
} from '../../../../apps/web/test/fixtures/camera';
import { instanceOf } from '../../../../apps/web/test/helpers/assert';

interface Shown {
  stream: MediaStream;
  videoClass: string;
  part?: string;
  backdrop?: boolean;
  fill?: boolean;
}

type Places = Record<'first' | 'second', Shown | null>;

let log: VideoLog;

beforeEach(() => {
  vi.stubGlobal('MediaStream', FakeStream);
  log = logVideos();
});

afterEach(() => {
  vi.restoreAllMocks();
  removeSourceLog();
});

// Two places in the page, `first` ahead of `second`, each with a camera or nothing.
function renderPlaces(initial: Partial<Places>): { places: Places; video: (place: keyof Places) => HTMLVideoElement } {
  const places = shallowReactive<Places>({ first: null, second: null, ...initial });
  const place = (name: keyof Places) => {
    const shown = places[name];
    return h('div', { 'data-place': name }, shown ? [h(CameraVideo, shown)] : []);
  };
  render(defineComponent(() => () => [place('first'), place('second')]));
  return {
    places,
    video: (name) =>
      instanceOf(document.querySelector(`[data-place="${name}"] > video`), HTMLVideoElement, `${name} video`)
  };
}

const nextTask = (): Promise<void> => new Promise((resolve) => setTimeout(resolve));

// The first frames are over and the picture is shown.
async function start(video: HTMLVideoElement): Promise<void> {
  video.dispatchEvent(new Event('playing'));
  await vi.waitFor(() => {
    expect(video.style.opacity).toBe('');
    expect(video.style.width).toBe('');
  });
}

const big: Omit<Shown, 'stream'> = { videoClass: 'big', part: 'participant-video', fill: true };
const small: Omit<Shown, 'stream'> = { videoClass: 'small' };

test.each([
  { from: 'first', to: 'second' },
  { from: 'second', to: 'first' }
] as const)('a camera moving from the $from place to the $to keeps its video', async ({ from, to }) => {
  const stream = new MediaStream();
  const { places, video } = renderPlaces({ [from]: { stream, ...big } });
  const element = video(from);
  await start(element);
  expect(element.className).toBe('big');
  expect(element.getAttribute('data-vr-part')).toBe('participant-video');
  expect(element.style.objectFit).toBe('fill');
  expect(element.muted).toBe(true);
  expect(element.autoplay).toBe(true);
  expect(element.hasAttribute('playsinline')).toBe(true);

  places[from] = null;
  places[to] = { stream, ...small };
  await nextTick();

  expect(video(to)).toBe(element);
  expect(log.sources(element)).toEqual([stream]);
  expect(element.className).toBe('small');
  expect(element.hasAttribute('data-vr-part')).toBe(false);
  expect(element.style.objectFit).toBe('');
  // Safari is nudged to lay it out in its new box, with the picture left visible.
  expect(element.style.width).toBe('calc(100% + 1px)');
  expect(element.style.opacity).toBe('');
  await vi.waitFor(() => expect(element.style.width).toBe(''));
  await nextTask();
  expect(element.isConnected).toBe(true);
  expect(log.sources(element)).toEqual([stream]);
  expect(parkedVideos()).toEqual([]);
});

test('two places swapping their cameras in one update swap the videos', async () => {
  const mine = new MediaStream();
  const theirs = new MediaStream();
  const { places, video } = renderPlaces({
    first: { stream: mine, ...big },
    second: { stream: theirs, ...small }
  });
  const myVideo = video('first');
  const theirVideo = video('second');

  places.first = { stream: theirs, ...big };
  places.second = { stream: mine, ...small };
  await nextTick();

  expect(video('first')).toBe(theirVideo);
  expect(video('second')).toBe(myVideo);
  expect(theirVideo.className).toBe('big');
  expect(myVideo.className).toBe('small');
  expect(log.sources(myVideo)).toEqual([mine]);
  expect(log.sources(theirVideo)).toEqual([theirs]);
});

test('two places showing one camera get a video each, and a released one is taken again', async () => {
  const stream = new MediaStream();
  const { places, video } = renderPlaces({ first: { stream, ...big }, second: { stream, ...small } });
  const first = video('first');
  const second = video('second');
  expect(second).not.toBe(first);

  places.first = null;
  places.second = null;
  places.first = { stream, ...small };
  places.second = null;
  await nextTick();
  expect(video('first')).toBe(first);

  await nextTask();
  expect(second.isConnected).toBe(false);
  expect(log.sources(second)).toEqual([stream, null]);
  expect(log.sources(first)).toEqual([stream]);
});

test('a camera replaced in its place keeps the video, shown all along', async () => {
  const before = new MediaStream();
  const after = new MediaStream();
  const { places, video } = renderPlaces({ first: { stream: before, ...big } });
  const element = video('first');
  await start(element);

  places.first = { stream: after, ...big };
  await nextTick();

  expect(video('first')).toBe(element);
  expect(element.style.opacity).toBe('');
  expect(log.sources(element)).toEqual([before, after]);
  await nextTask();
  expect(element.isConnected).toBe(true);
  expect(log.sources(element)).toEqual([before, after]);
});

test('a video nobody takes waits out of reach until the next task, then goes without stopping the camera', async () => {
  const stream = new FakeStream();
  const camera: MediaStream = Object.assign(new MediaStream(), stream);
  const { places, video } = renderPlaces({ first: { stream: camera, ...big } });
  const element = video('first');

  places.first = null;
  await nextTick();
  expect(parkedVideos()).toContain(element);
  const parking = element.parentElement;
  expect(parking?.getAttribute('aria-hidden')).toBe('true');
  expect(parking?.hasAttribute('inert')).toBe(true);
  expect(log.sources(element)).toEqual([camera]);

  await nextTask();
  expect(element.isConnected).toBe(false);
  expect(parkedVideos()).toEqual([]);
  expect(log.sources(element)).toEqual([camera, null]);
  expect(stream.track.stop).not.toHaveBeenCalled();

  places.first = { stream: camera, ...big };
  await nextTick();
  expect(video('first')).not.toBe(element);
});

test.each([
  { case: 'ended', end: (stream: FakeStream) => Object.assign(stream.track, { readyState: 'ended' }) },
  {
    case: 'was replaced in its stream',
    end: (stream: FakeStream) => {
      const next = { ...stream.track };
      stream.getVideoTracks = () => [next];
    }
  }
])('a video whose camera track $case is not handed on', async ({ end }) => {
  const stream = new FakeStream();
  const camera: MediaStream = Object.assign(new MediaStream(), {
    getVideoTracks: () => stream.getVideoTracks()
  });
  const { places, video } = renderPlaces({ first: { stream: camera, ...big } });
  const old = video('first');

  end(stream);
  places.first = null;
  places.second = { stream: camera, ...small };
  await nextTick();

  expect(video('second')).not.toBe(old);
  await nextTask();
  expect(old.isConnected).toBe(false);
});

test('a blurred backdrop and the picture itself are never handed to each other', async () => {
  const stream = new MediaStream();
  const { places, video } = renderPlaces({ first: { stream, videoClass: 'blur', backdrop: true } });
  const backdrop = video('first');
  expect(backdrop.getAttribute('aria-hidden')).toBe('true');
  // Only the picture itself is kept fitted.
  expect(backdrop.style.opacity).toBe('');

  places.first = null;
  places.second = { stream, ...big };
  await nextTick();

  expect(video('second')).not.toBe(backdrop);
  expect(video('second').hasAttribute('aria-hidden')).toBe(false);
});

test('a browser that can move an element without taking it out is asked to', async () => {
  const moveBefore = vi.fn(function (this: Node, node: Node, child: Node | null): void {
    this.insertBefore(node, child);
  });
  Object.defineProperty(Element.prototype, 'moveBefore', { configurable: true, value: moveBefore });
  try {
    const stream = new MediaStream();
    const { places, video } = renderPlaces({ first: { stream, ...big } });
    const element = video('first');

    places.first = null;
    places.second = { stream, ...small };
    await nextTick();

    expect(video('second')).toBe(element);
    expect(moveBefore.mock.calls.map(([node]) => node)).toEqual([element, element]);
  } finally {
    Reflect.deleteProperty(Element.prototype, 'moveBefore');
  }
});
