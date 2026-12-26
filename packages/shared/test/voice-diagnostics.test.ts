import assert from 'node:assert/strict';
import test from 'node:test';
import { voicePollForSocket, type VoicePoll } from '../src/contracts/realtime.ts';
import { validateClientCommand } from '../src/realtime.ts';

const legacy = {
  roomId: 'room-0001',
  peerId: 'peer-0001',
  sessionToken: 's'.repeat(32),
  rttMs: null,
  jitterBufferMs: 30,
  transport: null,
  uplink: { packets: 0, lost: 0 },
  heard: [],
  receiveEngine: 'native',
  nativeHeard: { concealedSamples: 400, gaps: 1 }
} satisfies VoicePoll;

const report = (payload: unknown) => validateClientCommand({ type: 'room.voice.report', payload });

test('an unconfirmed socket sends the exact legacy poll, while both forms validate with the new API', () => {
  const modern: VoicePoll = {
    ...legacy,
    nativeHeard: { ...legacy.nativeHeard, playedSamples: 48_000 },
    diagnostics: { version: 1, elapsedMs: 3010, continuity: 'continuous' }
  };
  assert.deepEqual(voicePollForSocket(modern, false), legacy);
  assert.equal(voicePollForSocket(modern, true), modern);
  assert.ok(report(legacy).ok);
  assert.deepEqual(report(modern), { ok: true, envelope: { type: 'room.voice.report', payload: modern } });
});

test('diagnostics reject out-of-bounds intervals, mismatched source engines and impossible sample totals', () => {
  const valid = { version: 1, elapsedMs: 3000, continuity: 'continuous' };
  for (const diagnostics of [
    { ...valid, elapsedMs: 60_000 },
    { ...valid, elapsedMs: null },
    { ...valid, microphone: { measured: 1, discontinuous: 0, values: {} } },
    { ...valid, native: { measured: 1, discontinuous: 0, values: { receivedSamples: 1, concealedSamples: 2 } } },
    { ...valid, native: { measured: 1, discontinuous: 0, values: { concealedSamples: 1, silentConcealedSamples: 2 } } },
    { ...valid, native: { measured: 1, discontinuous: 0, values: { targetDelaySampleSeconds: 1 } } },
    { ...valid, native: { measured: 0, discontinuous: 1, values: { receivedSamples: 1 } } }
  ]) {
    assert.deepEqual(report({ ...legacy, diagnostics }), { ok: false, code: 'invalid_payload' });
  }
  assert.deepEqual(report({ ...legacy, nativeHeard: { ...legacy.nativeHeard, playedSamples: 10 } }), {
    ok: false,
    code: 'invalid_payload'
  });
});

test('the speech watch rides in the diagnostics of a browser poll only, and its seconds add up', () => {
  const stream = {
    peerId: 'peer-0002',
    ticks: 3,
    unstable: 1,
    bad: 1,
    vanished: 0,
    peakShortMs: 310,
    peakLongMs: 330
  };
  const { nativeHeard: _native, ...browser } = { ...legacy, receiveEngine: 'browser' as const };
  const diagnostics = { version: 1 as const, elapsedMs: 3000, continuity: 'continuous' as const, speech: [stream] };
  assert.ok(report({ ...browser, diagnostics }).ok);
  assert.ok(!('diagnostics' in voicePollForSocket({ ...browser, diagnostics }, false)));
  for (const payload of [
    { ...legacy, diagnostics },
    { ...browser, diagnostics: { ...diagnostics, speech: [{ ...stream, ticks: 1 }] } }
  ])
    assert.deepEqual(report(payload), { ok: false, code: 'invalid_payload' });
});
