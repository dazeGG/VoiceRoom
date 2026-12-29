import { Type, type Static } from 'typebox';

export const VOICE_DIAGNOSTICS_HELLO_ID = 'voice-diagnostics-v1';
export const MAX_VOICE_DIAGNOSTIC_INTERVAL_MS = 10_000;
export const MAX_VOICE_DIAGNOSTIC_VALUE = 100_000_000;
export const MAX_VOICE_DIAGNOSTIC_SOURCES = 1024;

const Count = Type.Integer({ minimum: 0, maximum: MAX_VOICE_DIAGNOSTIC_VALUE });
const SampleSeconds = Type.Number({ minimum: 0, maximum: MAX_VOICE_DIAGNOSTIC_VALUE });

/** Optional deltas. A missing value means it could not be measured. */
export const VoiceDiagnosticValues = Type.Object({
  receivedSamples: Type.Optional(Count),
  concealedSamples: Type.Optional(Count),
  silentConcealedSamples: Type.Optional(Count),
  concealmentEvents: Type.Optional(Count),
  discardedPackets: Type.Optional(Count),
  acceleratedSamples: Type.Optional(Count),
  deceleratedSamples: Type.Optional(Count),
  // Each seconds sum is weighted by its own emitted-sample denominator.
  actualDelaySampleSeconds: Type.Optional(SampleSeconds),
  actualDelayEmittedSamples: Type.Optional(Count),
  targetDelaySampleSeconds: Type.Optional(SampleSeconds),
  targetDelayEmittedSamples: Type.Optional(Count)
});
export type VoiceDiagnosticValues = Static<typeof VoiceDiagnosticValues>;
const isDiagnosticSignal = (key: string): key is keyof VoiceDiagnosticValues =>
  Object.hasOwn(VoiceDiagnosticValues.properties, key);
export const VOICE_DIAGNOSTIC_SIGNALS: ReadonlyArray<keyof VoiceDiagnosticValues> = Object.keys(
  VoiceDiagnosticValues.properties
).filter(isDiagnosticSignal);
const SourceCount = Type.Integer({ minimum: 0, maximum: MAX_VOICE_DIAGNOSTIC_SOURCES });
export const VoiceDiagnosticAudio = Type.Object({
  measured: SourceCount,
  discontinuous: SourceCount,
  values: VoiceDiagnosticValues
});
export type VoiceDiagnosticAudio = Static<typeof VoiceDiagnosticAudio>;

const WatchTicks = Type.Integer({ minimum: 0, maximum: 600 });
const WatchMs = Type.Integer({ minimum: 0, maximum: 10_000 });
/** One speaker over one poll as the listener's one-second watch judged it (speech-watch.ts). */
export const SpeechWatchStream = Type.Object({
  peerId: Type.String({ minLength: 8, maxLength: 80 }),
  /** Judged seconds; those not named below were good. */
  ticks: WatchTicks,
  unstable: WatchTicks,
  bad: WatchTicks,
  vanished: WatchTicks,
  /** The most made-up speech any two and any five seconds held. */
  peakShortMs: WatchMs,
  peakLongMs: WatchMs
});
export type SpeechWatchStream = Static<typeof SpeechWatchStream>;

const Elapsed = Type.Number({ exclusiveMinimum: 0, maximum: MAX_VOICE_DIAGNOSTIC_INTERVAL_MS });
export const VoiceDiagnosticsPoll = Type.Object({
  version: Type.Literal(1),
  // Elapsed collector time from a monotonic clock. The API buckets by receipt time.
  elapsedMs: Type.Union([Elapsed, Type.Null()]),
  continuity: Type.Enum(['continuous', 'baseline', 'gap', 'engine-switch']),
  microphone: Type.Optional(VoiceDiagnosticAudio),
  screen: Type.Optional(VoiceDiagnosticAudio),
  native: Type.Optional(VoiceDiagnosticAudio),
  /** Browser receive only. An API that does not know it ignores it. */
  speech: Type.Optional(Type.Array(SpeechWatchStream, { maxItems: 64 }))
});
export type VoiceDiagnosticsPoll = Static<typeof VoiceDiagnosticsPoll>;

function validDelay(seconds: number | undefined, samples: number | undefined): boolean {
  if (seconds === undefined || samples === undefined) return seconds === samples;
  return samples ? seconds <= samples * 600 : seconds === 0;
}

export function validVoiceDiagnosticValues(values: VoiceDiagnosticValues): boolean {
  const { receivedSamples, concealedSamples, silentConcealedSamples } = values;
  return (
    (receivedSamples === undefined || concealedSamples === undefined || concealedSamples <= receivedSamples) &&
    (concealedSamples === undefined ||
      silentConcealedSamples === undefined ||
      silentConcealedSamples <= concealedSamples) &&
    (receivedSamples === undefined ||
      silentConcealedSamples === undefined ||
      silentConcealedSamples <= receivedSamples) &&
    validDelay(values.actualDelaySampleSeconds, values.actualDelayEmittedSamples) &&
    validDelay(values.targetDelaySampleSeconds, values.targetDelayEmittedSamples)
  );
}

export function validVoiceDiagnosticsPoll(poll: VoiceDiagnosticsPoll, engine: 'browser' | 'native'): boolean {
  const { elapsedMs, continuity, microphone, screen, native, speech } = poll;
  return (
    !(engine === 'native' && speech) &&
    (speech ?? []).every(({ ticks, unstable, bad, vanished }) => unstable + bad + vanished <= ticks) &&
    (continuity === 'continuous') === (elapsedMs !== null) &&
    !(engine === 'native' ? microphone : native) &&
    [microphone, screen, native].every(
      (audio) =>
        !audio ||
        ((audio.measured > 0 || !Object.keys(audio.values).length) &&
          (continuity === 'continuous' || !audio.measured) &&
          validVoiceDiagnosticValues(audio.values))
    )
  );
}
