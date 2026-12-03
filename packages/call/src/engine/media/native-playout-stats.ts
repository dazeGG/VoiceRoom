import type { NativeVoiceStats } from '../desktop-capabilities';
import { counterGrowth, speechConcealment } from './rtc-stats';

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
  const emitted = counterGrowth(now.jitterBufferEmittedCount, before.jitterBufferEmittedCount);
  deltas.bufferSamples += emitted;
  deltas.bufferSeconds +=
    now.jitterBufferEmittedCount < before.jitterBufferEmittedCount
      ? now.jitterBufferDelaySeconds
      : counterGrowth(now.jitterBufferDelaySeconds, before.jitterBufferDelaySeconds);
  deltas.playedSamples +=
    !now.totalSamplesReceived || before.totalSamplesReceived === undefined
      ? emitted
      : counterGrowth(now.totalSamplesReceived, before.totalSamplesReceived);
  deltas.concealedSamples += counterGrowth(
    speechConcealment(now.concealedSamples, now.silentConcealedSamples),
    speechConcealment(before.concealedSamples, before.silentConcealedSamples)
  );
  deltas.gaps += counterGrowth(now.concealmentEvents, before.concealmentEvents);
}

// An exclusive owner has no browser RTCPeerConnection. Only report samples
// from the helper that owns playout for the currently authenticated seat.
let active: { id: string; previous?: NativeVoiceStats; deltas?: VoiceDeltas } | undefined;

export function beginOwnerPlayout(id: string): void {
  if (id) active = { id };
}

export function endOwnerPlayout(id: string): void {
  if (active?.id === id) active = undefined;
}

export function observeOwnerPlayout(id: string, sample: NativeVoiceStats): void {
  if (!active || active.id !== id) return;
  if (active.previous) {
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
