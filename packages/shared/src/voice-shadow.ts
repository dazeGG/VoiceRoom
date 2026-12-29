import type { NetworkLevel } from './contracts/rooms.ts';
import type { HeardCounts, VoiceVerdict } from './voice-quality.ts';

// Experimental listener-only policy. Receipt times bound observations, never
// the length of an audible interruption. No speaker or room identifiers persist.
export type ShadowSignal = 'speech' | 'delay' | 'capture' | 'output';
type Episode = {
  signal: ShadowSignal;
  firstMs: number;
  lastMs: number;
  observations: number;
  continued: boolean;
};
/** The one-second speech watch (speech-watch.ts) over a minute, from clients that run it. */
export type SpeechWatchMinute = {
  version: 1;
  /** Judged seconds, summed over the speakers; those not named below were good. */
  ticks: number;
  unstable: number;
  bad: number;
  vanished: number;
  peakShortMs: number;
  peakLongMs: number;
  /** Polls the watch would have shown this peer as hearing badly, and as heard badly. */
  hearsBadly: number;
  heardBadly: number;
  /** Polls by the level the pill showed, then by the one the watch would have. */
  compared: Record<NetworkLevel, Record<NetworkLevel, number>>;
};

export type ShadowMinute = {
  version: 1;
  observed: number;
  estimated: number;
  unknown: number;
  anomalous: number;
  candidate: number;
  paired: number;
  both: number;
  legacyOnly: number;
  candidateOnly: number;
  peakConcealedMs: number;
  episodes: Episode[];
  truncated: boolean;
  watch?: SpeechWatchMinute | undefined;
};
export type ShadowReading = {
  at: number;
  legacy: VoiceVerdict | null;
  heard: readonly HeardCounts[];
  /**
   * Native counts are one total over all receive streams. `streams` is the most
   * that can have contributed, as the server knows it (no client reports it).
   * Without it no amount of audio is impossible: the wire contract's cap is the
   * only limit, and only concealing more than was played is refused.
   */
  native?: { concealedSamples: number; playedSamples?: number | undefined; streams?: number | undefined } | null;
  captureInterrupted: boolean;
  outputInterrupted: boolean;
  discontinuous?: boolean;
  /** Older browser polls cannot distinguish missing counters from zero. */
  concealmentAvailable?: boolean;
};

export function newShadowMinute(): ShadowMinute {
  return {
    version: 1,
    observed: 0,
    estimated: 0,
    unknown: 0,
    anomalous: 0,
    candidate: 0,
    paired: 0,
    both: 0,
    legacyOnly: 0,
    candidateOnly: 0,
    peakConcealedMs: 0,
    episodes: [],
    truncated: false
  };
}

const MAX_EPISODES = 12;
const MAX_INTERVAL_MS = 6000;
const MIN_SAMPLES = 24000;
const SAMPLES_PER_MS = 48;

export function createVoiceShadow() {
  let lastAt: number | undefined;
  let lastNative = false;
  let previousSpike = false;
  let active = new Map<ShadowSignal, Episode>();
  return (minute: ShadowMinute, reading: ShadowReading) => {
    const { at, legacy, native } = reading;
    const elapsed = lastAt === undefined ? 0 : at - lastAt;
    const contiguous =
      elapsed > 0 && elapsed <= MAX_INTERVAL_MS && lastNative === (native !== undefined) && !reading.discontinuous;
    const crossedMinute = lastAt !== undefined && Math.floor(lastAt / 60000) !== Math.floor(at / 60000);
    lastAt = at;
    lastNative = native !== undefined;
    const next = new Map<ShadowSignal, Episode>();
    function mark(signal: ShadowSignal) {
      const prev = contiguous ? active.get(signal) : undefined;
      const offset = at % 60000;
      if (prev && !crossedMinute) {
        prev.lastMs = offset;
        prev.observations++;
        next.set(signal, prev);
      } else if (minute.episodes.length < MAX_EPISODES) {
        const episode = { signal, firstMs: offset, lastMs: offset, observations: 1, continued: !!prev };
        minute.episodes.push(episode);
        next.set(signal, episode);
      } else minute.truncated = true;
    }

    // Keep distinct symptoms even when speech coverage is unknown.
    if (reading.captureInterrupted) mark('capture');
    if (reading.outputInterrupted) mark('output');
    if (legacy?.cause === 'delay') mark('delay');
    let measured = false;
    let anomaly = false;
    let peak = 0;
    function observe(samples: number, concealed: number, streams: number) {
      if (concealed > samples || samples > streams * MAX_INTERVAL_MS * SAMPLES_PER_MS) {
        anomaly = true;
        return;
      }
      if (samples < MIN_SAMPLES) return;
      measured = true;
      peak = Math.max(peak, concealed / SAMPLES_PER_MS);
    }
    if (native === undefined) {
      for (const stream of reading.heard) observe(stream.packets * 960, stream.concealedSamples, 1);
    } else if (native?.playedSamples !== undefined) {
      observe(native.playedSamples, native.concealedSamples, native.streams ?? Infinity);
    }
    if (anomaly) minute.anomalous++;
    if (native === undefined && !reading.concealmentAvailable && peak === 0) measured = false;
    if (!measured || anomaly || !contiguous) {
      minute.unknown++;
      previousSpike = false;
    } else {
      minute.observed++;
      if (native === undefined) minute.estimated++;
      minute.peakConcealedMs = Math.max(minute.peakConcealedMs, Math.round(peak));
      // Trial settings only. Repeated moderate disruption must come from
      // separate intervals. A severe single interval remains visible.
      const spike = peak >= 150;
      const candidate = peak >= 300 || (spike && previousSpike);
      previousSpike = spike;
      if (candidate) {
        minute.candidate++;
        mark('speech');
      }
      // Compare only verdicts that can describe this listener's speech.
      if (legacy && (legacy.level === 'good' || legacy.cause === 'hears_badly')) {
        minute.paired++;
        if (legacy.level === 'good') {
          if (candidate) minute.candidateOnly++;
        } else if (candidate) minute.both++;
        else minute.legacyOnly++;
      }
    }
    active = next;
  };
}
