// One voice message plays at a time. Only the pause function of the playing
// one is remembered, so no element is held in shared state.

let stopCurrent: (() => void) | null = null;

export function claimPlayback(pause: () => void): void {
  if (stopCurrent !== pause) stopCurrent?.();
  stopCurrent = pause;
}

export function releasePlayback(pause: () => void): void {
  if (stopCurrent === pause) stopCurrent = null;
}

/** Stops whatever plays, for instance before recording. */
export function stopVoicePlayback(): void {
  stopCurrent?.();
}
