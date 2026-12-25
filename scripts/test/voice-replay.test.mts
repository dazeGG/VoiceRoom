import test from 'node:test';
import assert from 'node:assert/strict';
import { alignSpeech, features, mergeDamage, speechSlots, waveformMatch } from '../voice-bench/replay/align.mts';
import { publishFmtp, relayCandidate } from '../voice-bench/replay/browser.mts';
import { policyMetrics, rangeOf } from '../voice-bench/replay/metrics.mts';
import { classifyPacket, parseRtp } from '../voice-bench/replay/packets.mts';
import { attributable } from '../voice-bench/replay/report.mts';
import { buildSchedule, lostSpeechFrames, SCENARIOS, SLOT_MS } from '../voice-bench/replay/schedule.mts';
import { replayPolls, replayWatch, type Sample } from '../voice-bench/replay/tracker.mts';
import { decodeWav, encodeWav } from '../voice-bench/replay/wav.mts';

function must<T>(value: T | null | undefined): T {
  assert.ok(value !== null && value !== undefined);
  return value;
}
const scenario = (name: string) => must(SCENARIOS[name]);

/** 55 s of speech in sentences of 3.2 s with 0.8 s pauses. */
const speech = Array.from({ length: 2750 }, (_, slot) => slot % 200 < 160);

const rtp = (payloadType: number, timestamp: number, extension = false) => {
  const packet = Buffer.alloc(extension ? 30 : 22);
  packet[0] = extension ? 0x90 : 0x80;
  packet[1] = payloadType;
  packet.writeUInt16BE(7, 2);
  packet.writeUInt32BE(timestamp, 4);
  if (extension) packet.writeUInt16BE(1, 14);
  return packet;
};

test('only RTP is told apart for impairment', () => {
  assert.equal(classifyPacket(Uint8Array.of(0, 1)), 'stun');
  assert.equal(classifyPacket(Uint8Array.of(22, 254)), 'dtls');
  assert.equal(classifyPacket(Uint8Array.of(0x80, 200)), 'rtcp');
  assert.equal(classifyPacket(Uint8Array.of(0x81, 205)), 'rtcp');
  assert.equal(classifyPacket(rtp(63, 1)), 'rtp');
  assert.equal(classifyPacket(rtp(63 | 0x80, 1)), 'rtp');
  assert.equal(classifyPacket(Uint8Array.of(64, 0)), 'other');
  assert.deepEqual(parseRtp(rtp(63, 4800)), { payloadType: 63, sequence: 7, timestamp: 4800, payloadBytes: 10 });
  assert.equal(parseRtp(rtp(111, 4800, true))?.payloadBytes, 10);
  assert.equal(parseRtp(Uint8Array.of(0x80, 200, 0, 0)), null);
});

test('schedules repeat for a seed and differ between seeds', () => {
  for (const scenario of Object.values(SCENARIOS)) {
    assert.deepEqual(buildSchedule(scenario, speech, 2), buildSchedule(scenario, speech, 2));
  }
  assert.notDeepEqual(
    buildSchedule(scenario('hole-1x300'), speech, 1),
    buildSchedule(scenario('hole-1x300'), speech, 2)
  );
});

test('one hole, three and fifteen lose the same speech; single packets lose none', () => {
  const longest = (slots: number[]) => {
    let best = 0;
    slots.reduce((run, slot, i) => {
      const next = slot === (slots[i - 1] ?? -9) + 1 ? run + 1 : 1;
      best = Math.max(best, next);
      return next;
    }, 0);
    return best * SLOT_MS;
  };
  for (const seed of [1, 2, 3]) {
    for (const [name, hole] of [
      ['hole-1x300', 300],
      ['hole-3x100', 100],
      ['hole-15x20', 20]
    ] as const) {
      const schedule = buildSchedule(scenario(name), speech, seed);
      const lost = lostSpeechFrames(schedule, speech);
      assert.equal(lost.length * SLOT_MS, 300, name);
      assert.equal(longest(lost), hole, name);
      assert.ok(must(schedule.span).toMs - must(schedule.span).fromMs <= 3100, name);
    }
    assert.equal(lostSpeechFrames(buildSchedule(scenario('single-15x20-red'), speech, seed), speech).length, 0);
    for (const name of ['pause-1x300', 'pause-3x100', 'pause-15x20']) {
      const schedule = buildSchedule(scenario(name), speech, seed);
      assert.ok(schedule.actions.length > 0);
      assert.ok(
        schedule.actions.every((action) => !speech[action.slot]),
        name
      );
    }
  }
});

test('loss scenarios reach their mean, bursty ones in longer runs', () => {
  const drops = (name: string) => buildSchedule(scenario(name), speech, 1).actions.map((a) => a.slot);
  const runs = (slots: number[]) => slots.filter((slot, i) => slot !== (slots[i - 1] ?? -9) + 1).length;
  for (const pct of [3, 10, 20, 30]) assert.ok(Math.abs(drops(`spread-${pct}`).length - 7.5 * pct) <= 2);
  for (const name of ['burst-10-short', 'burst-10-long']) assert.ok(Math.abs(drops(name).length - 75) <= 4, name);
  assert.ok(runs(drops('burst-10-long')) < runs(drops('burst-10-short')));
  const outage = drops('outage-8s');
  assert.equal(outage.length, 400);
  assert.equal(must(outage.at(-1)) - must(outage[0]), 399);
});

test('a stall holds packets until it ends, then releases them together', () => {
  const { actions } = buildSchedule(scenario('stall-500'), speech, 1);
  const releases = actions.map((a) => a.slot * SLOT_MS + (a.kind === 'delay' ? a.delayMs : NaN));
  assert.equal(actions.length, 25);
  assert.equal(new Set(releases).size, 1);
});

test('a stall begins inside speech, or with a sentence when asked', () => {
  const first = (name: string) => must(buildSchedule(scenario(name), speech, 1).actions[0]).slot;
  const inside = first('stall-500');
  assert.ok(speech.slice(inside - 10, inside + 10).every(Boolean));
  const onset = first('stall-500-onset');
  assert.ok(speech.slice(onset, onset + 10).every(Boolean));
  assert.ok(!speech.slice(onset - 25, onset).some(Boolean));
});

/** Deterministic noise in bursts whose colour changes, so every stretch is unlike the next. */
function voice(seconds: number): Int16Array {
  const samples = new Int16Array(seconds * 48_000);
  let state = 1;
  let held = 0;
  for (let i = 0; i < samples.length; i++) {
    state = (Math.imul(state, 1103515245) + 12345) | 0;
    const colour = ((Math.floor(i / 4800) * 37) % 19) / 20;
    held = held * colour + (state / 2 ** 31) * (1 - colour);
    samples[i] = i % 96_000 < 72_000 ? Math.round(held * 12_000) : 0;
  }
  return samples;
}

const ms = (value: number) => value * 48;

test('the detector finds a hole, a break and nothing in an exact copy', () => {
  const source = voice(6);
  const late = (from: Int16Array, delayMs: number) => {
    const out = new Int16Array(from.length + ms(delayMs));
    out.set(from, ms(delayMs));
    return out;
  };
  const exact = alignSpeech(features(source), features(late(source, 80)));
  assert.deepEqual(exact.damage, []);
  assert.equal(exact.delayMs.median, 80);

  const holed = late(source, 80);
  holed.fill(0, ms(2280), ms(2580));
  const [hole, ...others] = mergeDamage(alignSpeech(features(source), features(holed)).damage);
  assert.equal(others.length, 0);
  assert.ok(Math.abs(must(hole).fromMs - 2280) <= 30 && Math.abs(must(hole).toMs - 2580) <= 30, JSON.stringify(hole));

  // Half a second of nothing inserted mid-speech: nothing is lost, the flow breaks.
  const stalled = new Int16Array(source.length + ms(580));
  stalled.set(source.subarray(0, ms(2500)), ms(80));
  stalled.set(source.subarray(ms(2500)), ms(3080));
  const breaks = alignSpeech(features(source), features(stalled)).damage.filter((d) => d.kind === 'break');
  assert.equal(breaks.length, 1);
  assert.ok(Math.abs(must(breaks[0]).toMs - must(breaks[0]).fromMs - 500) <= 30);
});

test('a short substitution shows in the waveform against a clean run', () => {
  const source = voice(4);
  const recording = source.slice();
  // Same colour, other samples: a spectral comparison would pass it.
  for (let i = ms(2200); i < ms(2240); i++) recording[i] = must(source[i - ms(1000)]);
  const clean = waveformMatch(source, source, new Int32Array(400));
  const { damage } = alignSpeech(features(source), features(recording), {
    waveform: { source, recording, clean }
  });
  assert.equal(damage.length, 1);
  assert.equal(must(damage[0]).kind, 'altered');
  assert.ok(Math.abs(must(damage[0]).sourceMs - 2200) <= 20);
});

test('speech slots follow the level of the source', () => {
  const slots = speechSlots(features(voice(2)));
  assert.equal(slots[10], true);
  assert.equal(slots[90], false);
});

test('latency metrics count delay, persistence, misses and false warnings', () => {
  const polls = (warned: number[]) =>
    Array.from({ length: 12 }, (_, i) => ({ atMs: i * 3000, warning: warned.includes(i * 3000) }));
  const damage = [{ fromMs: 10_000, toMs: 10_500 }];
  assert.deepEqual(policyMetrics(polls([12_000, 15_000, 18_000, 21_000, 24_000]), damage), {
    warnDelayMs: 2000,
    clearDelayMs: 16_500,
    missed: 0,
    stretches: 1,
    cleanWarnings: 4,
    staleWarnings: 0
  });
  const none = policyMetrics(polls([]), damage);
  assert.equal(none.warnDelayMs, null);
  assert.equal(none.clearDelayMs, null);
  assert.equal(none.missed, 1);
  assert.equal(policyMetrics(polls([33_000]), damage).staleWarnings, 1);
  assert.equal(policyMetrics(polls([3000]), []).cleanWarnings, 1);
  assert.deepEqual(rangeOf([3, null, 1, 2]), { min: 1, median: 2, max: 3, n: 3 });
  assert.equal(rangeOf([null]), null);
});

test('damage is attributed only to the impaired stretch and its recovery', () => {
  const at = (sourceMs: number) => ({ kind: 'missing' as const, fromMs: sourceMs, toMs: sourceMs + 20, sourceMs });
  const damage = [at(1000), at(15_100), at(20_000), at(40_000)];
  assert.deepEqual(
    attributable(damage, { fromMs: 15_000, toMs: 16_000 }).map((d) => d.sourceMs),
    [15_100, 20_000]
  );
  assert.equal(attributable(damage, null).length, 3);
});

test('polls run the client counters and the server tracker', () => {
  // 50 packets and 48000 samples a second; from 15 s to 18 s a third of the speech is made up.
  const samples: Sample[] = [];
  for (let atMs = -6000; atMs <= 36_000; atMs += 100) {
    const s = (atMs + 6000) / 1000;
    const bad = Math.min(3, Math.max(0, atMs / 1000 - 15));
    samples.push({
      atMs,
      listener: [
        {
          id: 'in',
          type: 'inbound-rtp',
          kind: 'audio',
          ssrc: 1,
          timestamp: atMs + 7000,
          packetsReceived: Math.round(s * 50 - bad * 16),
          packetsLost: Math.round(bad * 16),
          totalSamplesReceived: Math.round(s * 48_000),
          concealedSamples: Math.round(bad * 16_000),
          silentConcealedSamples: 0,
          concealmentEvents: Math.round(bad * 5)
        }
      ],
      speaker: []
    });
  }
  const polls = replayPolls(samples, 0, false);
  assert.ok(polls.filter((p) => p.atMs <= 15_000).every((p) => !p.warning && !p.shadow));
  const first = must(polls.find((p) => p.warning));
  assert.equal(first.atMs, 18_000);
  assert.match(first.listener, /:hears_badly$/);
  assert.ok(first.shadow);
  // The five-poll window holds the warning after the last bad poll.
  assert.ok(must(polls.find((p) => p.atMs === 27_000)).warning);
  assert.ok(!must(polls.find((p) => p.atMs === 33_000)).warning);
  const watch = replayWatch(samples, 0).filter((tick) => tick.state !== null && tick.state !== 'good');
  assert.equal(must(watch[0]).atMs, 16_000);
  assert.equal(must(watch.at(-1)).atMs, 22_000);
});

test('the publication offer is pointed at the relay and asks for DTX', () => {
  const sdp = [
    'm=audio 5000 UDP/TLS/RTP/SAVPF 63 111',
    'a=candidate:1 1 udp 2113937151 192.168.1.5 5000 typ host generation 0',
    'a=candidate:2 1 udp 2113932031 2001::1 5001 typ host generation 0',
    'a=fmtp:111 minptime=10;useinbandfec=1'
  ].join('\r\n');
  const moved = relayCandidate(sdp, 6000);
  assert.deepEqual(moved.real, { address: '192.168.1.5', port: 5000 });
  assert.match(moved.sdp, /192\.168\.1\.5 6000 typ host/);
  assert.ok(!moved.sdp.includes('2001::1'));
  assert.match(publishFmtp(moved.sdp), /useinbandfec=1;usedtx=1;maxaveragebitrate=64000/);
  assert.equal(decodeWav(encodeWav(Int16Array.of(1, -2, 3))).join(), '1,-2,3');
});
