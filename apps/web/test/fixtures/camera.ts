// A camera for jsdom, which has no media: a stream with one video track, and a
// log of what each <video> was given to play.

import { vi, type MockInstance } from 'vitest';

// A class instance, like a real MediaStream: Vue does not proxy a value whose type tag is not a plain object.
// Stubbed as the global MediaStream, so `new MediaStream()` builds one.
export class FakeStream {
  readonly track: { readyState: MediaStreamTrackState; stop: () => void } = { readyState: 'live', stop: vi.fn() };

  getVideoTracks(): FakeStream['track'][] {
    return [this.track];
  }

  get [Symbol.toStringTag](): string {
    return 'MediaStream';
  }
}

export interface VideoLog {
  play: MockInstance<HTMLMediaElement['play']>;
  /** Every value written to `srcObject` of this element, in order. */
  sources(video: HTMLMediaElement): unknown[];
}

/**
 * Records `srcObject` writes and keeps `play()` quiet. Call `vi.restoreAllMocks()`
 * afterwards, and `removeSourceLog()` to give the prototype back.
 */
export function logVideos(): VideoLog {
  const written = new WeakMap<HTMLMediaElement, unknown[]>();
  const sources = (video: HTMLMediaElement): unknown[] => written.get(video) ?? [];
  Object.defineProperty(HTMLMediaElement.prototype, 'srcObject', {
    configurable: true,
    get(this: HTMLMediaElement) {
      return sources(this).at(-1) ?? null;
    },
    set(this: HTMLMediaElement, value: unknown) {
      written.set(this, [...sources(this), value]);
    }
  });
  return { play: vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined), sources };
}

export function removeSourceLog(): void {
  Reflect.deleteProperty(HTMLMediaElement.prototype, 'srcObject');
}

/** Elements waiting for another tile to take them. */
export function parkedVideos(): HTMLVideoElement[] {
  return [...document.querySelectorAll<HTMLVideoElement>('[data-camera-parking] video')];
}
