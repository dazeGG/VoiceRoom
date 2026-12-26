import assert from 'node:assert/strict';
import test from 'node:test';
import { createSpeechWatch, type SpeechCounters } from '../src/speech-watch.ts';

/** Readings a second apart; each entry is what that second added. */
function run(seconds: { made?: number; silent?: number; packets?: number }[], extra: SpeechCounters = {}) {
  const judge = createSpeechWatch();
  const total = { timestamp: 1000, packetsReceived: 0, concealedSamples: 0, silentConcealedSamples: 0 };
  judge({ ...total, ...extra });
  return seconds.map(({ made = 0, silent = 0, packets = 50 }) => {
    total.timestamp += 1000;
    total.packetsReceived += packets;
    total.concealedSamples += (made + silent) * 48;
    total.silentConcealedSamples += silent * 48;
    return judge({ ...total, ...extra })?.state ?? null;
  });
}
const quiet = (seconds: number) => Array.from({ length: seconds }, () => ({}));

test('a lost word is red at once and is gone five seconds later', () => {
  assert.deepEqual(run([{}, { made: 310 }, ...quiet(6)]), [
    'good',
    'bad',
    'bad',
    'unstable',
    'unstable',
    'unstable',
    'good',
    'good'
  ]);
});

test('short breaks add up to yellow; the same loss that RED repaired stays green', () => {
  assert.deepEqual(run([{ made: 100 }, {}, { made: 100 }]), ['good', 'good', 'unstable']);
  assert.deepEqual(run([{ made: 20 }, { made: 20 }, { made: 20 }, { made: 20 }, { made: 20 }]), Array(5).fill('good'));
});

test('made-up silence is not lost speech', () => {
  assert.deepEqual(run([{ silent: 900 }, { silent: 900 }]), ['good', 'good']);
});

test('a voice whose packets stop has vanished; a pause with comfort noise has not', () => {
  assert.deepEqual(run([{}, { packets: 0 }, { packets: 0 }, { packets: 0 }, {}]), [
    'good',
    'good',
    'vanished',
    'vanished',
    'good'
  ]);
  assert.deepEqual(run([{}, { packets: 2 }, { packets: 3 }, { packets: 2 }]), Array(4).fill('good'));
});

test('a speaker nothing came from yet has not vanished', () => {
  assert.deepEqual(run([{ packets: 0 }, { packets: 0 }, { packets: 0 }]), Array(3).fill('good'));
});

test("the browser's own packet time sharpens the silence, but only when the counter agrees with it", () => {
  const judge = createSpeechWatch();
  const counters = { concealedSamples: 0, silentConcealedSamples: 0 };
  judge({ ...counters, timestamp: 1000, packetsReceived: 0 });
  judge({ ...counters, timestamp: 2000, packetsReceived: 40, lastPacketReceivedTimestamp: 1700 });
  assert.equal(
    judge({ ...counters, timestamp: 3000, packetsReceived: 40, lastPacketReceivedTimestamp: 1700 })?.state,
    'vanished'
  );
  const other = createSpeechWatch();
  other({ ...counters, timestamp: 1000, packetsReceived: 0 });
  assert.equal(
    other({ ...counters, timestamp: 2000, packetsReceived: 40, lastPacketReceivedTimestamp: 5 })?.state,
    'good'
  );
});

test('readings that cannot be compared are not judged, and nothing is carried across them', () => {
  const judge = createSpeechWatch();
  const at = (timestamp: number, packetsReceived: number, concealed: number, silent: number | undefined = 0) =>
    judge({
      timestamp,
      packetsReceived,
      concealedSamples: concealed * 48,
      silentConcealedSamples: silent === undefined ? undefined : silent * 48
    });
  assert.equal(at(1000, 50, 0), null, 'the first reading');
  assert.equal(at(2000, 100, 400)?.state, 'bad');
  assert.equal(at(2000, 100, 400), null, 'the same reading again');
  assert.equal(at(9000, 400, 900), null, 'a gap');
  assert.equal(at(10_000, 450, 900)?.state, 'good');
  assert.equal(at(11_000, 10, 0), null, 'a restarted counter');
  assert.equal(at(12_000, 60, 0)?.state, 'good');
  assert.equal(judge({ timestamp: 13_000, packetsReceived: 90, concealedSamples: 48_000 }), null, 'silence unknown');
  assert.equal(judge({ timestamp: 14_000, packetsReceived: 140 }), null, 'a browser without the counter');
});
