// Playing one recording through an <audio> element: a message in the feed and
// the preview of one not sent yet. Only one of them plays at a time.

import { computed, onBeforeUnmount, ref, watch, type ShallowRef } from 'vue';
import { useCallActivityStore } from '@/shared/call-activity.store';
import { claimPlayback, releasePlayback } from './voice-player';

interface VoicePlaybackOptions {
  /** The element that plays, once it is rendered. */
  audio: Readonly<ShallowRef<HTMLAudioElement | null>>;
  /** The recorder's own measure: a recorded stream often has no length of its own. */
  duration: () => number;
  /** The playback speed; pitch stays as recorded. */
  rate?: () => number;
  /** Sound really started, not just asked for. */
  onStarted?: () => void;
  onEnded?: () => void;
}

export function useVoicePlayback({ audio, duration, rate, onStarted, onEnded }: VoicePlaybackOptions) {
  const playing = ref(false);
  const failed = ref(false);
  /** Milliseconds into the recording. */
  const position = ref(0);
  const callActivity = useCallActivityStore();

  const started = computed(() => playing.value || position.value > 0);
  /** The accent share of the waveform: all of it until playback starts, none after a failure. */
  const progress = computed(() => {
    if (failed.value) return 0;
    if (!started.value) return 1;
    return duration() ? position.value / duration() : 0;
  });

  function applyRate(): void {
    const element = audio.value;
    if (!element || !rate) return;
    element.preservesPitch = true;
    element.defaultPlaybackRate = rate();
    element.playbackRate = rate();
  }

  function pause(): void {
    if (!playing.value) return;
    playing.value = false;
    audio.value?.pause();
  }

  function stopped(): void {
    playing.value = false;
    releasePlayback(pause);
  }

  async function play(): Promise<void> {
    const element = audio.value;
    if (!element) return;
    claimPlayback(pause);
    playing.value = true;
    applyRate();
    try {
      await element.play();
    } catch (error) {
      // A pause that came before playback began rejects too; that is no failure.
      if (!playing.value || (error instanceof DOMException && error.name === 'AbortError')) return;
      // A browser may refuse a start nobody pressed for: the button stays for them.
      if (error instanceof DOMException && error.name === 'NotAllowedError') stopped();
      else fail();
    }
  }

  function toggle(): void {
    if (playing.value) pause();
    else void play();
  }

  function fail(): void {
    stopped();
    failed.value = true;
  }

  function retry(): void {
    failed.value = false;
    audio.value?.load();
    void play();
  }

  function applyPosition(): void {
    const element = audio.value;
    if (element && position.value && Math.abs(element.currentTime * 1000 - position.value) > 500) {
      element.currentTime = position.value / 1000;
    }
  }

  function seek(milliseconds: number): void {
    position.value = milliseconds;
    if (audio.value) audio.value.currentTime = milliseconds / 1000;
  }

  /** The listeners of the `<audio>` element. */
  const events = {
    timeupdate: () => {
      if (!playing.value || !audio.value) return;
      position.value = Math.min(duration(), audio.value.currentTime * 1000);
    },
    loadedmetadata: () => {
      applyRate();
      applyPosition();
    },
    playing: () => {
      applyPosition();
      if (playing.value) onStarted?.();
    },
    pause: () => {
      playing.value = false;
    },
    ended: () => {
      position.value = 0;
      stopped();
      onEnded?.();
    },
    error: fail
  };

  if (rate) watch(rate, applyRate);
  watch(
    () => callActivity.active,
    (active) => {
      if (active) pause();
    }
  );

  onBeforeUnmount(() => {
    pause();
    releasePlayback(pause);
  });

  return { playing, failed, position, started, progress, play, pause, toggle, retry, seek, events };
}
