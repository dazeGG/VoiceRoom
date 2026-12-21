import type { PlayoutPoll, VoicePoll } from '@voiceroom/shared/contracts/realtime';
import {
  VOICE_DIAGNOSTIC_SIGNALS,
  type VoiceDiagnosticAudio,
  type VoiceDiagnosticsPoll,
  type VoiceDiagnosticValues
} from '@voiceroom/shared/contracts/voice-measurements';

type AudioTotals = {
  measured: number;
  discontinuous: number;
  signals: Partial<Record<keyof VoiceDiagnosticValues, { sum: number; polls: number }>>;
};

type EngineTotals = {
  elapsedMs: number;
  continuity: Record<VoiceDiagnosticsPoll['continuity'], number>;
  microphone?: AudioTotals;
  screen?: AudioTotals;
  native?: AudioTotals;
  nativeHeard?: { polls: number; playedSamples: number; concealedSamples: number; events: number };
  browserOutput?: PlayoutPoll & { polls: number };
};

/** Versioned numeric rollup for a participant-minute, grouped by the receive engine used in each poll. */
export type VoiceMinuteDiagnostics = {
  version: 1;
  byEngine: Partial<Record<'browser' | 'native', EngineTotals>>;
};

function addAudio(totals: AudioTotals | undefined, audio: VoiceDiagnosticAudio): AudioTotals {
  const result = totals ?? { measured: 0, discontinuous: 0, signals: {} };
  result.measured += audio.measured;
  result.discontinuous += audio.discontinuous;
  for (const signal of VOICE_DIAGNOSTIC_SIGNALS) {
    const value = audio.values[signal];
    if (value === undefined) continue;
    const count = (result.signals[signal] ??= { sum: 0, polls: 0 });
    count.sum += value;
    count.polls += 1;
  }
  return result;
}

export function collectVoiceMinuteDiagnostics(
  current: VoiceMinuteDiagnostics | undefined,
  poll: Pick<VoicePoll, 'receiveEngine' | 'diagnostics' | 'nativeHeard' | 'playout'>
): VoiceMinuteDiagnostics | undefined {
  const { receiveEngine, diagnostics, nativeHeard, playout } = poll;
  const playedSamples = receiveEngine === 'native' ? nativeHeard?.playedSamples : undefined;
  if (!receiveEngine || (!diagnostics && playedSamples === undefined)) return current;

  const result = current ?? { version: 1, byEngine: {} };
  const engine = (result.byEngine[receiveEngine] ??= {
    elapsedMs: 0,
    continuity: { continuous: 0, baseline: 0, gap: 0, 'engine-switch': 0 }
  });
  if (diagnostics) {
    engine.continuity[diagnostics.continuity] += 1;
    engine.elapsedMs += diagnostics.elapsedMs ?? 0;
    if (diagnostics.microphone) engine.microphone = addAudio(engine.microphone, diagnostics.microphone);
    if (diagnostics.screen) engine.screen = addAudio(engine.screen, diagnostics.screen);
    if (diagnostics.native) engine.native = addAudio(engine.native, diagnostics.native);
    if (diagnostics.elapsedMs !== null && playout && playout.synthesizedSeconds <= playout.totalSeconds) {
      const output = (engine.browserOutput ??= { totalSeconds: 0, synthesizedSeconds: 0, events: 0, polls: 0 });
      output.totalSeconds += playout.totalSeconds;
      output.synthesizedSeconds += playout.synthesizedSeconds;
      output.events += playout.events;
      output.polls += 1;
    }
  }
  if (nativeHeard && playedSamples !== undefined) {
    const counts = (engine.nativeHeard ??= { polls: 0, playedSamples: 0, concealedSamples: 0, events: 0 });
    counts.playedSamples += playedSamples;
    counts.concealedSamples += nativeHeard.concealedSamples;
    counts.events += nativeHeard.gaps;
    counts.polls += 1;
  }
  return result;
}
