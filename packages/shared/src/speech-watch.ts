// What a listener hears of one speaker, judged every second from the receiver's
// own counters. The length of a break decides how it sounds, not the share of
// lost packets: in a blind test of the replay bench (docs/testing/voice-bench.md,
// one listener, 25 patterns) evenly spread loss of 30 % went unnoticed, breaks
// of 80-230 ms were annoying and every break of 310 ms and longer took words.
//
// Experimental: the room's pill still shows voice-quality.ts. The server only
// records what this rule would have said beside it.

export type SpeechState = 'good' | 'unstable' | 'bad' | 'vanished';

export const SPEECH_WATCH_INTERVAL_MS = 1000;
export const SPEECH_WATCH_LIMITS = {
  /** Made-up speech over five seconds. */
  unstable: { windowMs: 5000, concealedMs: 160 },
  /** Made-up speech over two seconds: a break long enough to take a word. */
  bad: { windowMs: 2000, concealedMs: 250 },
  /** Opus sends comfort noise every 400 ms in a pause, so a longer silence of packets is not a pause. */
  vanishedMs: 1200
} as const;

/** Readings further apart than this are not one continuous watch: a throttled tab, a sleeping computer. */
const MAX_INTERVAL_MS = 2500;
/** Timers drift; without this a window of two seconds would span three readings half of the time. */
const WINDOW_SLACK_MS = 250;
const SAMPLES_PER_MS = 48;

/** The inbound-rtp counters the watch reads, named as getStats names them. */
export interface SpeechCounters {
  timestamp?: number | undefined;
  packetsReceived?: number | undefined;
  concealedSamples?: number | undefined;
  silentConcealedSamples?: number | undefined;
  lastPacketReceivedTimestamp?: number | undefined;
}

export interface SpeechReading {
  state: SpeechState;
  /** Made-up speech over the two windows, for choosing the limits again later. */
  shortMs: number;
  longMs: number;
}

interface Point {
  at: number;
  packets: number;
  concealed: number;
  silent: number;
}

/** One speaker's watch. Null for a reading that cannot be judged: the first one, a gap, a restarted or missing counter. */
export function createSpeechWatch(): (counters: SpeechCounters) => SpeechReading | null {
  let points: Point[] = [];
  /** When the last packet came. */
  let arrivedAt: number | null = null;

  return (counters) => {
    const { timestamp: at, packetsReceived: packets, concealedSamples, silentConcealedSamples } = counters;
    if (
      at === undefined ||
      packets === undefined ||
      concealedSamples === undefined ||
      // Without the silent part, made-up silence would read as made-up speech.
      (silentConcealedSamples === undefined && concealedSamples > 0)
    ) {
      points = [];
      arrivedAt = null;
      return null;
    }
    const now: Point = { at, packets, concealed: concealedSamples, silent: silentConcealedSamples ?? 0 };
    const before = points.at(-1);
    if (before && at <= before.at) return null;
    if (
      !before ||
      at - before.at > MAX_INTERVAL_MS ||
      packets < before.packets ||
      now.concealed < before.concealed ||
      now.silent < before.silent
    ) {
      points = [now];
      arrivedAt = null;
      return null;
    }
    points.push(now);
    const oldest = at - SPEECH_WATCH_LIMITS.unstable.windowMs - WINDOW_SLACK_MS;
    while ((points[1]?.at ?? Infinity) <= oldest) points.shift();

    if (packets > before.packets) {
      // Trust the browser's own time of the packet only where the counter agrees with it.
      const told = counters.lastPacketReceivedTimestamp;
      arrivedAt = told !== undefined && told > before.at && told <= at ? told : at;
    }

    const concealedMs = (windowMs: number) => {
      const from = points.findLast((point) => point.at <= at - windowMs + WINDOW_SLACK_MS) ?? points[0] ?? now;
      const spoken = now.concealed - from.concealed - (now.silent - from.silent);
      return Math.max(0, Math.round(spoken / SAMPLES_PER_MS));
    };
    const { unstable, bad, vanishedMs } = SPEECH_WATCH_LIMITS;
    const shortMs = concealedMs(bad.windowMs);
    const longMs = concealedMs(unstable.windowMs);
    // A speaker nothing came from yet has not vanished.
    const vanished = arrivedAt !== null && at - arrivedAt >= vanishedMs;
    const state = vanished
      ? 'vanished'
      : shortMs >= bad.concealedMs
        ? 'bad'
        : longMs >= unstable.concealedMs
          ? 'unstable'
          : 'good';
    return { state, shortMs, longMs };
  };
}
