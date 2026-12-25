import assert from 'node:assert/strict';
import test from 'node:test';
import { createVoiceShadow, newShadowMinute, type ShadowReading } from '../src/voice-shadow.ts';

function sample(at: number, ms: number): ShadowReading {
  return {
    at,
    concealmentAvailable: true,
    heard: [{ packets: 150, lost: 0, concealedSamples: ms * 48, gaps: ms ? 1 : 0 }],
    legacy: { level: 'good', cause: null },
    captureInterrupted: false,
    outputInterrupted: false
  };
}

test('zero from a browser without evidence of counter support stays unclassified', () => {
  const add = createVoiceShadow();
  const minute = newShadowMinute();
  add(minute, sample(0, 0));
  add(minute, { ...sample(3000, 0), concealmentAvailable: false });
  assert.equal(minute.unknown, 2);
  assert.equal(minute.paired, 0);
});

test('one burst can overlap five legacy verdicts without duplicating an incident', () => {
  const add = createVoiceShadow();
  const minute = newShadowMinute();
  add(minute, sample(0, 0));
  for (let i = 1; i <= 5; i++) {
    add(minute, { ...sample(i * 3000, i === 1 ? 250 : 0), legacy: { level: 'bad', cause: 'hears_badly' } });
  }
  assert.equal(minute.legacyOnly, 5);
  assert.equal(minute.candidate, 0);
  assert.equal(minute.peakConcealedMs, 250);
  assert.equal(minute.paired, 5);
  assert.equal(minute.unknown, 1);
});

test('adjacent moderate bursts confirm once and a minute boundary preserves continuity', () => {
  const add = createVoiceShadow();
  const first = newShadowMinute();
  const second = newShadowMinute();
  for (const at of [48000, 51000, 54000, 57000]) add(first, sample(at, 200));
  add(second, { ...sample(60000, 310), legacy: { level: 'bad', cause: 'hears_badly' } });
  add(second, { ...sample(63000, 0), legacy: { level: 'unstable', cause: 'delay' } });
  assert.equal(first.candidateOnly, 2);
  assert.deepEqual(first.episodes, [
    { signal: 'speech', firstMs: 54000, lastMs: 57000, observations: 2, continued: false }
  ]);
  assert.equal(second.both, 1);
  assert.equal(second.paired, 1);
  assert.equal(second.episodes[0]?.continued, true);
  assert.equal(second.episodes[1]?.signal, 'delay');
});

test('gaps, invalid samples and engine changes break continuity. Native samples have their own denominator', () => {
  const add = createVoiceShadow();
  const m = newShadowMinute();
  for (const at of [0, 3000, 15000, 18000]) add(m, sample(at, 200));
  add(m, sample(21000, 4000));
  add(m, { ...sample(24000, 300), native: null });
  add(m, { ...sample(27000, 300), native: { concealedSamples: 960 } });
  add(m, { ...sample(30000, 0), native: { concealedSamples: 18000, playedSamples: 144000 } });
  assert.equal(m.anomalous, 1);
  assert.equal(m.unknown, 5);
  assert.equal(m.candidate, 1);
  assert.equal(m.peakConcealedMs, 375);
});

test('cap episode detail without dropping counts or treating missing samples as clean', () => {
  const add = createVoiceShadow();
  const m = newShadowMinute();
  for (let i = 0; i < 20; i++) {
    add(m, { ...sample(i * 3000, 0), heard: [], captureInterrupted: i % 2 === 0, outputInterrupted: i % 2 === 0 });
  }
  assert.equal(m.truncated, true);
  assert.equal(m.episodes.length, 12);
  assert.equal(m.unknown, 20);
  assert.equal(m.observed, 0);
});

/** A native poll: one total over all the helper's receive streams. */
function nativeSample(at: number, playedSamples: number, concealedSamples = 0, streams?: number): ShadowReading {
  return { ...sample(at, 0), heard: [], native: { playedSamples, concealedSamples, streams } };
}

/** The counts of the second of two adjacent polls, the only one that can be measured. */
function second(reading: (at: number) => ShadowReading) {
  const add = createVoiceShadow();
  const minute = newShadowMinute();
  add(minute, reading(0));
  add(minute, reading(3000));
  return { observed: minute.observed, anomalous: minute.anomalous };
}

const measured = { observed: 1, anomalous: 0 };
const refused = { observed: 0, anomalous: 2 };

test('a native total is bounded by all its streams, not by one', () => {
  for (const streams of [1, 2, 3, 4, 11]) {
    assert.deepEqual(
      second((at) => nativeSample(at, streams * 144_000, 0, streams)),
      measured,
      `${streams}`
    );
    assert.deepEqual(
      second((at) => nativeSample(at, streams * 288_000, 0, streams)),
      measured,
      `${streams}`
    );
    assert.deepEqual(
      second((at) => nativeSample(at, streams * 288_000 + 1, 0, streams)),
      refused,
      `${streams}`
    );
  }
  assert.deepEqual(
    second((at) => nativeSample(at, 576_000, 576_001, 4)),
    refused
  );
});

test('a native total without a known stream count is refused only for concealing more than it played', () => {
  assert.deepEqual(
    second((at) => nativeSample(at, 576_000)),
    measured
  );
  assert.deepEqual(
    second((at) => nativeSample(at, 576_000, 576_001)),
    refused
  );
});

test('a browser speaker keeps the bound of one stream', () => {
  const browser = (packets: number) => (at: number) => ({
    ...sample(at, 0),
    heard: [
      { packets: 150, lost: 0, concealedSamples: 0, gaps: 0 },
      { packets, lost: 0, concealedSamples: 0, gaps: 0 }
    ]
  });
  assert.deepEqual(second(browser(300)), measured);
  assert.deepEqual(second(browser(301)), refused);
});
