import {
  MAX_VOICE_DIAGNOSTIC_INTERVAL_MS,
  MAX_VOICE_DIAGNOSTIC_SOURCES,
  MAX_VOICE_DIAGNOSTIC_VALUE,
  VOICE_DIAGNOSTIC_SIGNALS,
  validVoiceDiagnosticValues,
  type VoiceDiagnosticAudio,
  type VoiceDiagnosticsPoll,
  type VoiceDiagnosticValues
} from '@voiceroom/shared/contracts/voice-measurements';
import type { RtcStat } from './rtc-stats';

type AudioKind = 'microphone' | 'screen';
type Engine = 'browser' | 'native';
type Counters = { [Signal in keyof VoiceDiagnosticValues]-?: number | undefined };
type Reading = { kind: AudioKind; report: RtcStat; stale?: true };

export type DiagnosticReadings = Map<object, Map<string, Reading>>;

export function observeDiagnosticAudio(readings: DiagnosticReadings, source: object, kind: AudioKind, report: RtcStat) {
  const reports = readings.get(source) ?? new Map<string, Reading>();
  reports.set(report.id, { kind, report });
  readings.set(source, reports);
}

function counters(report: RtcStat): Counters {
  return {
    receivedSamples: report.totalSamplesReceived,
    concealedSamples: report.concealedSamples,
    silentConcealedSamples: report.silentConcealedSamples,
    concealmentEvents: report.concealmentEvents,
    discardedPackets: report.packetsDiscarded,
    acceleratedSamples: report.removedSamplesForAcceleration,
    deceleratedSamples: report.insertedSamplesForDeceleration,
    actualDelaySampleSeconds: report.jitterBufferDelay,
    actualDelayEmittedSamples: report.jitterBufferDelay === undefined ? undefined : report.jitterBufferEmittedCount,
    targetDelaySampleSeconds: report.jitterBufferTargetDelay,
    targetDelayEmittedSamples:
      report.jitterBufferTargetDelay === undefined ? undefined : report.jitterBufferEmittedCount
  };
}

export function diagnosticDelta(now: Partial<Counters>, before: Partial<Counters>): VoiceDiagnosticValues | undefined {
  const values: VoiceDiagnosticValues = {};
  for (const signal of VOICE_DIAGNOSTIC_SIGNALS) {
    const current = now[signal];
    const previous = before[signal];
    if (current === undefined || previous === undefined) continue;
    const delta = current - previous;
    const sampleSeconds = signal === 'actualDelaySampleSeconds' || signal === 'targetDelaySampleSeconds';
    if (
      !Number.isFinite(delta) ||
      previous < 0 ||
      delta < 0 ||
      delta > MAX_VOICE_DIAGNOSTIC_VALUE ||
      (!sampleSeconds && (!Number.isSafeInteger(current) || !Number.isSafeInteger(previous)))
    )
      return undefined;
    values[signal] = delta;
  }
  if (values.actualDelayEmittedSamples === undefined) delete values.actualDelaySampleSeconds;
  if (values.targetDelayEmittedSamples === undefined) delete values.targetDelaySampleSeconds;
  return validVoiceDiagnosticValues(values) ? values : undefined;
}

export function addDiagnosticInterval(audio: VoiceDiagnosticAudio, values: VoiceDiagnosticValues | undefined): void {
  if (!values) {
    audio.discontinuous += 1;
    return;
  }
  if (audio.measured === 0) {
    audio.values = values;
  } else {
    // Each reported sum covers every measured interval in its source group.
    const summed: VoiceDiagnosticValues = {};
    for (const signal of VOICE_DIAGNOSTIC_SIGNALS) {
      const current = values[signal];
      const sum = audio.values[signal];
      if (current !== undefined && sum !== undefined) summed[signal] = sum + current;
    }
    audio.values = summed;
  }
  audio.measured += 1;
}

function rtcDelta(report: RtcStat, before: RtcStat | undefined): VoiceDiagnosticValues | undefined {
  if (!before || report.ssrc !== before.ssrc || report.timestamp === undefined || before.timestamp === undefined)
    return undefined;
  const elapsed = report.timestamp - before.timestamp;
  if (
    elapsed <= 0 ||
    elapsed > MAX_VOICE_DIAGNOSTIC_INTERVAL_MS ||
    (report.packetsReceived !== undefined &&
      before.packetsReceived !== undefined &&
      report.packetsReceived < before.packetsReceived)
  )
    return undefined;
  return diagnosticDelta(counters(report), counters(before));
}

export function emptyDiagnosticAudio(): VoiceDiagnosticAudio {
  return { measured: 0, discontinuous: 0, values: {} };
}

function boundedAudio(audio: VoiceDiagnosticAudio | undefined): VoiceDiagnosticAudio | undefined {
  // Keep the entire poll within the contract even if the user agent gives implausible aggregates.
  if (!audio || audio.measured > MAX_VOICE_DIAGNOSTIC_SOURCES || audio.discontinuous > MAX_VOICE_DIAGNOSTIC_SOURCES)
    return undefined;
  if (Object.values(audio.values).some((value) => value > MAX_VOICE_DIAGNOSTIC_VALUE))
    return {
      measured: 0,
      discontinuous: Math.min(MAX_VOICE_DIAGNOSTIC_SOURCES, audio.discontinuous + audio.measured),
      values: {}
    };
  return audio;
}

export function createVoiceDiagnosticsCollector() {
  let previous: { at: number; engine: Engine; readings: DiagnosticReadings } | undefined;

  function collect(
    at: number,
    engine: Engine,
    readings: DiagnosticReadings,
    native: VoiceDiagnosticAudio | undefined
  ): VoiceDiagnosticsPoll {
    const elapsed = previous ? at - previous.at : 0;
    const continuity = !previous
      ? 'baseline'
      : previous.engine !== engine
        ? 'engine-switch'
        : elapsed <= 0 || elapsed > MAX_VOICE_DIAGNOSTIC_INTERVAL_MS
          ? 'gap'
          : 'continuous';
    const audio = { microphone: emptyDiagnosticAudio(), screen: emptyDiagnosticAudio() };
    for (const [source, reports] of readings) {
      for (const [id, reading] of reports) {
        const { kind, report } = reading;
        const before = previous?.readings.get(source)?.get(id);
        if (
          continuity === 'continuous' &&
          before?.kind === kind &&
          before.report.ssrc === report.ssrc &&
          report.timestamp !== undefined &&
          before.report.timestamp !== undefined &&
          report.timestamp <= before.report.timestamp
        )
          reading.stale = true;
        addDiagnosticInterval(
          audio[kind],
          continuity === 'continuous' && before?.kind === kind && !before.stale
            ? rtcDelta(report, before.report)
            : undefined
        );
      }
    }
    for (const [source, reports] of previous?.readings ?? []) {
      for (const [id, { kind }] of reports) {
        if (kind === 'microphone' && engine === 'native') continue;
        if (readings.get(source)?.get(id)?.kind !== kind) audio[kind].discontinuous += 1;
      }
    }
    previous = { at, engine, readings };
    const microphone = boundedAudio(audio.microphone);
    const screen = boundedAudio(audio.screen);
    const measuredNative = continuity === 'continuous' && engine === 'native' ? boundedAudio(native) : undefined;
    return {
      version: 1,
      continuity,
      elapsedMs: continuity === 'continuous' ? elapsed : null,
      ...(engine === 'browser' && microphone && (microphone.measured || microphone.discontinuous)
        ? { microphone }
        : {}),
      ...(screen && (screen.measured || screen.discontinuous) ? { screen } : {}),
      ...(measuredNative && { native: measuredNative })
    };
  }

  return {
    collect,
    reset: () => {
      previous = undefined;
    }
  };
}
