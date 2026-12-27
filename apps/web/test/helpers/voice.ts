// Fakes for voice message playback: jsdom has no media engine.

import { vi } from 'vitest';
import type { Attachment } from '@voiceroom/shared/contracts/messages';

export function voiceAttachment(id: string, extra: Partial<Attachment> = {}): Attachment {
  return {
    id,
    url: `/api/media/attachments/${id}/file`,
    width: null,
    height: null,
    kind: 'file',
    name: 'voice.m4a',
    mimeType: 'audio/mp4',
    bytes: 1000,
    context: 'dm',
    state: 'ready',
    order: 0,
    voice: { durationMs: 14_000, peaks: [10, 50, 90] },
    ...extra
  };
}

/** The elements asked to play and to pause, in order. */
export function stubPlayback() {
  const played: HTMLMediaElement[] = [];
  const paused: HTMLMediaElement[] = [];
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    }
  );
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(function (this: HTMLMediaElement) {
    played.push(this);
    return Promise.resolve();
  });
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(function (this: HTMLMediaElement) {
    paused.push(this);
  });
  vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {});
  return { played, paused };
}

/** The browser reports that sound is coming out, `seconds` into the file. */
export function heard(audio: HTMLMediaElement | undefined, seconds?: number): void {
  if (!audio) throw new Error('nothing played');
  if (seconds === undefined) {
    audio.dispatchEvent(new Event('playing'));
    return;
  }
  Object.defineProperty(audio, 'currentTime', { configurable: true, writable: true, value: seconds });
  audio.dispatchEvent(new Event('timeupdate'));
}

/** How many waveform bars carry the accent. */
export function accentBars(scope: Element): number {
  return scope.querySelectorAll('.ui-waveform__bar--played').length;
}
