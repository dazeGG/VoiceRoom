import { expect, test } from 'vitest';
import { readRtcStats } from '@voiceroom/call/engine/media/rtc-stats';
import { accumulateVoiceDeltas, emptyVoiceDeltas } from '@voiceroom/call/engine/media/native-playout-stats';
import type { NativeVoiceStats } from '@voiceroom/call/engine/desktop-capabilities';
import {
  createVoiceDiagnosticsCollector,
  observeDiagnosticAudio,
  type DiagnosticReadings
} from '@voiceroom/call/engine/media/voice-diagnostics';

function audio(
  readings: DiagnosticReadings,
  source: object,
  timestamp: number,
  kind: 'microphone' | 'screen',
  delta: number
) {
  const raw = {
    id: 'rtp',
    type: 'inbound-rtp',
    kind: 'audio',
    timestamp,
    ssrc: 2,
    totalSamplesReceived: 100_000 + delta,
    concealedSamples: 1000 + delta / 10,
    silentConcealedSamples: 500 + delta / 20,
    packetsDiscarded: 100 + delta / 100,
    insertedSamplesForDeceleration: 60 + delta / 10,
    jitterBufferEmittedCount: 100_000 + delta,
    jitterBufferDelay: 1000 + delta / 10,
    jitterBufferTargetDelay: 1000 + delta / 5
  };
  for (const report of readRtcStats([raw]).values()) observeDiagnosticAudio(readings, source, kind, report);
}

test('diagnostics measure microphone and screen sources separately and leave unsupported signals absent', () => {
  const collector = createVoiceDiagnosticsCollector();
  const microphone = {};
  const screen = {};
  const before: DiagnosticReadings = new Map();
  audio(before, microphone, 100, 'microphone', 0);
  audio(before, screen, 100, 'screen', 0);
  expect(collector.collect(100, 'browser', before, undefined)).toMatchObject({
    continuity: 'baseline',
    elapsedMs: null,
    microphone: { measured: 0, discontinuous: 1, values: {} }
  });
  const next: DiagnosticReadings = new Map();
  audio(next, microphone, 3100, 'microphone', 2000);
  audio(next, microphone, 3100, 'microphone', 2000);
  audio(next, screen, 3100, 'screen', 4000);
  const result = collector.collect(3150, 'browser', next, undefined);
  expect(result.elapsedMs).toBe(3050);
  expect(result.microphone).toEqual({
    measured: 1,
    discontinuous: 0,
    values: {
      receivedSamples: 2000,
      concealedSamples: 200,
      silentConcealedSamples: 100,
      discardedPackets: 20,
      deceleratedSamples: 200,
      actualDelaySampleSeconds: 200,
      actualDelayEmittedSamples: 2000,
      targetDelaySampleSeconds: 400,
      targetDelayEmittedSamples: 2000
    }
  });
  expect(result.screen?.values.receivedSamples).toBe(4000);

  const restart: DiagnosticReadings = new Map();
  audio(restart, microphone, 6100, 'microphone', 0);
  expect(collector.collect(6100, 'browser', restart, undefined)).toMatchObject({
    microphone: { measured: 0, discontinuous: 1 },
    screen: { measured: 0, discontinuous: 1 }
  });
  expect(collector.collect(6300, 'browser', restart, undefined).microphone?.discontinuous).toBe(1);
  const afterDuplicate: DiagnosticReadings = new Map();
  audio(afterDuplicate, microphone, 9100, 'microphone', 1000);
  expect(collector.collect(9200, 'browser', afterDuplicate, undefined).microphone).toEqual({
    measured: 0,
    discontinuous: 1,
    values: {}
  });
});

test('the first interval after switching engines or resuming from a gap only establishes a baseline', () => {
  const collector = createVoiceDiagnosticsCollector();
  const source = {};
  const native = { measured: 1, discontinuous: 0, values: { receivedSamples: 4000 } };
  expect(collector.collect(0, 'native', new Map(), native).native).toBeUndefined();
  expect(collector.collect(3000, 'native', new Map(), native).native).toEqual(native);
  const browser: DiagnosticReadings = new Map();
  audio(browser, source, 6000, 'microphone', 1000);
  expect(collector.collect(6000, 'browser', browser, native)).toMatchObject({
    continuity: 'engine-switch',
    elapsedMs: null,
    microphone: { measured: 0, discontinuous: 1 }
  });
  const resumed: DiagnosticReadings = new Map();
  audio(resumed, source, 19000, 'microphone', 14000);
  expect(collector.collect(19000, 'browser', resumed, undefined)).toMatchObject({
    continuity: 'gap',
    elapsedMs: null,
    microphone: { measured: 0, discontinuous: 1 }
  });
  const unsupported = createVoiceDiagnosticsCollector();
  unsupported.collect(0, 'browser', new Map(), undefined);
  expect(unsupported.collect(3000, 'browser', new Map(), undefined)).toEqual({
    version: 1,
    continuity: 'continuous',
    elapsedMs: 3000
  });
});

test('native diagnostics measure a stable aggregate and rebaseline a helper counter restart', () => {
  const first: NativeVoiceStats = {
    at: 1000,
    packetsReceived: 50,
    packetsLost: 1,
    rttSeconds: null,
    jitterBufferEmittedCount: 48_000,
    jitterBufferDelaySeconds: 1000,
    totalSamplesReceived: 48_000,
    concealedSamples: 300,
    silentConcealedSamples: 200,
    concealmentEvents: 1
  };
  const second: NativeVoiceStats = {
    ...first,
    at: 2000,
    packetsReceived: 100,
    jitterBufferEmittedCount: 96_000,
    jitterBufferDelaySeconds: 2000,
    totalSamplesReceived: 96_000,
    concealedSamples: 500,
    silentConcealedSamples: 300,
    concealmentEvents: 2
  };
  const deltas = emptyVoiceDeltas();
  accumulateVoiceDeltas(deltas, second, first);
  accumulateVoiceDeltas(deltas, { ...first, at: 3000 }, second);
  expect(deltas.diagnostics).toEqual({
    measured: 1,
    discontinuous: 1,
    values: {
      receivedSamples: 48_000,
      concealedSamples: 200,
      silentConcealedSamples: 100,
      concealmentEvents: 1,
      actualDelaySampleSeconds: 1000,
      actualDelayEmittedSamples: 48_000
    }
  });
});
