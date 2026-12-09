import { startCallRinger, startCallRingback, waitForCallRingerAudio } from '@voiceroom/call/engine';

/** Holds an origin-wide lock while `play` runs, so one tab sounds; a tab blocked by autoplay never takes it. */
async function soundOnThisDevice(lockName: string, signal: AbortSignal, play: () => void): Promise<void> {
  const locks = navigator.locks;
  // A tab blocked by autoplay must not hold the audible tab's lock.
  if (!locks || !(await waitForCallRingerAudio(signal)) || signal.aborted) return;
  // The notification router uses the same origin-wide locking mechanism.
  try {
    await locks.request(lockName, { signal }, () => {
      if (signal.aborted) return;
      return new Promise<void>((resolve) => {
        signal.addEventListener('abort', () => resolve(), { once: true });
        play();
      });
    });
  } catch {
    // A cancelled lock request or unavailable audio leaves the cards interactive.
  }
}

export function ringOnThisDevice(signal: AbortSignal): Promise<void> {
  return soundOnThisDevice('voice-room:incoming-call-ringer', signal, () => startCallRinger(signal));
}

/** The caller's ringback, for as long as the signal lives. */
export function ringbackOnThisDevice(signal: AbortSignal): Promise<void> {
  return soundOnThisDevice('voice-room:outgoing-call-ringback', signal, () => void startCallRingback(signal));
}
