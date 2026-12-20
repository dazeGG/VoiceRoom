import type { NativeVoiceStats } from '../desktop-capabilities';
import { advanceReceivePath } from '../core/native-receive-route';
import { monotonicDelta, recoveryDelta } from './voice-interval';

export interface VoiceDeltas {
  playedSamples: number;
  concealedSamples: number;
  gaps: number;
  bufferSeconds: number;
  bufferSamples: number;
}

export function emptyVoiceDeltas(): VoiceDeltas {
  return { playedSamples: 0, concealedSamples: 0, gaps: 0, bufferSeconds: 0, bufferSamples: 0 };
}

export function accumulateVoiceDeltas(deltas: VoiceDeltas, now: NativeVoiceStats, before: NativeVoiceStats): void {
  const emitted = monotonicDelta(now.jitterBufferEmittedCount, before.jitterBufferEmittedCount);
  if (emitted === undefined) return;
  const delay = monotonicDelta(now.jitterBufferDelaySeconds, before.jitterBufferDelaySeconds);
  if (delay !== undefined && emitted > 0) {
    deltas.bufferSamples += emitted;
    deltas.bufferSeconds += delay;
  }
  // Older helpers only expose emitted samples. Keep one denominator for both endpoints.
  const played =
    now.totalSamplesReceived === undefined && before.totalSamplesReceived === undefined
      ? emitted
      : monotonicDelta(now.totalSamplesReceived, before.totalSamplesReceived);
  const recovery = recoveryDelta(now, before, played, 'native');
  if (!played || !recovery) return;
  deltas.playedSamples += played;
  deltas.concealedSamples += recovery.concealedSamples;
  deltas.gaps += recovery.gaps;
}

// An exclusive owner has no browser RTCPeerConnection. Only report samples
// from the helper that owns playout for the currently authenticated seat.
let active: { id: string; previous?: NativeVoiceStats; deltas?: VoiceDeltas } | undefined;

export function beginOwnerPlayout(id: string): void {
  if (!id) return;
  advanceReceivePath();
  active = { id };
}

export function endOwnerPlayout(id: string): void {
  if (active?.id !== id) return;
  advanceReceivePath();
  active = undefined;
}

export function observeOwnerPlayout(id: string, sample: NativeVoiceStats): void {
  if (!active || active.id !== id) return;
  if (active.previous) {
    if (sample.at <= active.previous.at) return;
    active.deltas ??= emptyVoiceDeltas();
    accumulateVoiceDeltas(active.deltas, sample, active.previous);
  }
  active.previous = sample;
}

export function hasOwnerPlayout(): boolean {
  return active !== undefined;
}

export function takeOwnerPlayoutDeltas(): VoiceDeltas | undefined {
  const deltas = active?.deltas;
  if (active) delete active.deltas;
  return deltas;
}
