// How a call sounds, from what each listener actually played: the speech its
// receiver had to make up because packets came late or not at all, after RED,
// Opus FEC, loss concealment and the jitter buffer repaired what they could.
// Loss on the line says what the network did; this says what was heard, so
// Opus with RED needs no loss model of its own. How often the gaps come is
// what makes a voice sound broken, and how long they are is what makes it
// impossible to follow: a 20 ms gap takes a sliver of a sound, a 60 ms one a
// syllable.
//
// A listener cannot tell on its own whose fault a gap is: a packet the speaker
// never got to the server is missing for every listener. The server judges the
// room from all its listeners' reports instead (judgeVoice): a speaker most
// listeners hear badly is the one heard badly, a listener who hears most
// speakers badly is the one hearing badly. The room's pill and the admin panel
// show that one verdict. It is about the sound, not the line, so it can be
// unstable with a low ping and no loss: packets arriving unevenly, or a computer
// too busy to play them in time.

import type { NetworkLevel, VoiceCause } from './contracts/rooms.ts';

export type { VoiceCause };

/**
 * Where a listener rated the loss bench (scripts/voice-bench, two runs on
 * 2026-10-31, 22 steps of random loss, bursts and jitter) "noise" and "barely
 * audible", each threshold halfway between the steps on either side of it:
 * - unstable: 10 gaps a minute of speech (clean steps had up to 7, noisy ones
 *   12 and more). 12 a minute is three gaps in 15 seconds, so three is the
 *   fewest that say so: at 7 a minute, the most the bench rated clean, chance
 *   alone puts two gaps in about 40 % of windows with 12 seconds of speech. Or
 *   a dropout that shows at once: the latest poll lost 3 % of its speech and at
 *   least 150 ms, what WebRTC itself calls an interruption (kInterruptionLenMs
 *   in NetEQ). Or dropouts that keep coming, too few to be a rate: 3 % of the
 *   window's speech, where no step the bench rated clean went past 0.5 %.
 * - bad: 18 % of the window's speech made up (16.2 % was still followable,
 *   19.4 % was not), or 8 % in gaps of 50 ms and longer (5.5 % of 60 ms gaps
 *   was followable, 10.7 % of 64 ms gaps was not; short gaps ran 24-41 ms).
 * Mouth-to-ear delay past ITU-T G.114's 400 ms makes people talk over each
 * other; it never makes a call bad on its own.
 */
export const VOICE_THRESHOLDS = {
  unstable: {
    gapsPerSpeechMin: 10,
    minGaps: 3,
    pollConcealedPct: 3,
    pollConcealedMs: 150,
    windowConcealedPct: 3,
    mouthToEarMs: 400
  },
  bad: { concealedPct: 18, longGapConcealedPct: 8, longGapMs: 50 }
} as const;

/** The window gap rates and the bad levels are read over: five polls, about 15 seconds. */
export const VOICE_WINDOW_POLLS = 5;
/** Opus frames are 20 ms at 48 kHz. */
export const VOICE_SAMPLES_PER_PACKET = 960;
const SAMPLE_RATE = 48_000;
/**
 * Less speech than this (three seconds) says nothing of how a window or a
 * minute sounded: a DTX stream's silence alone comes to most of a second, and
 * one gap in it reads as a hundred a minute. Teams leaves a stream of under 500
 * packets (ten seconds) unclassified for the same reason.
 */
export const VOICE_MIN_SPEECH_SAMPLES = 144_000;
/** Less speech than this (half a second) in a poll cannot show a dropout. */
export const VOICE_MIN_POLL_SPEECH_SAMPLES = 24_000;
/**
 * The receiver plays 10 ms at a time, so a gap that made up voice made up about
 * this much at least. WebRTC also counts a concealment event for silence and
 * comfort noise (NetEQ ExpandedNoiseSamples), and nobody hears those as gaps.
 */
export const VOICE_MIN_GAP_SAMPLES = 480;
/** Capture, a 20 ms frame with the encoder's look-ahead, and playout, on top of the network and the jitter buffer. */
export const VOICE_CODEC_DELAY_MS = 40;

/** One speaker as one listener received it, over one poll or summed over several. */
export interface HeardCounts {
  /** Audio packets that arrived or were lost; silence under DTX sends almost none. */
  packets: number;
  lost: number;
  /** Samples made up for missing packets outside silence. */
  concealedSamples: number;
  /** Times the receiver started making sound up, as WebRTC counts them; heardGaps says how many can have been voice. */
  gaps: number;
}

export interface HeardStream {
  senderId: string;
  /** The latest stats poll. */
  latest: HeardCounts;
  /** The last VOICE_WINDOW_POLLS polls, the latest included. */
  window: HeardCounts;
}

/** One peer's stats poll, as its client sends it. */
export interface VoiceReport {
  peerId: string;
  rttMs: number | null;
  /** The average time a played sample waited in the jitter buffer. */
  jitterBufferMs: number | null;
  /** Our packets the server says it never got. */
  uplinkLossPct: number | null;
  heard: readonly HeardStream[];
}

export interface VoiceVerdict {
  level: NetworkLevel;
  cause: VoiceCause | null;
}

const CAUSE_ORDER: readonly VoiceCause[] = ['heard_badly', 'hears_badly', 'delay'];
const RANK: Record<NetworkLevel, number> = { good: 0, unstable: 1, bad: 2 };

const speechSamples = (counts: Pick<HeardCounts, 'packets'>) => Math.max(0, counts.packets) * VOICE_SAMPLES_PER_PACKET;
const concealedOf = (counts: Pick<HeardCounts, 'packets' | 'concealedSamples'>) =>
  Math.min(Math.max(0, counts.concealedSamples), speechSamples(counts));

/** How much speech the packets carried, in seconds. */
export const speechSeconds = (counts: Pick<HeardCounts, 'packets'>) => speechSamples(counts) / SAMPLE_RATE;

/**
 * The gaps that can have made up voice: no more than its concealed samples have
 * frames. Over one poll this drops the events it spent on silence alone; summed
 * over several it is only an upper bound, so the server takes it poll by poll.
 */
export function heardGaps(counts: Pick<HeardCounts, 'concealedSamples' | 'gaps'>): number {
  return Math.min(Math.max(0, counts.gaps), Math.floor(Math.max(0, counts.concealedSamples) / VOICE_MIN_GAP_SAMPLES));
}

/** The share of the speech that was made up, in percent; null with too little speech to tell. */
export function concealedSpeechPct(
  counts: Pick<HeardCounts, 'packets' | 'concealedSamples'>,
  minSpeechSamples: number = VOICE_MIN_SPEECH_SAMPLES
): number | null {
  const speech = speechSamples(counts);
  if (speech < minSpeechSamples) return null;
  return Math.round((concealedOf(counts) / speech) * 1000) / 10;
}

/** Gaps per minute of speech, as the packets measure it, so pauses do not water it down; null with too little speech. */
export function gapsPerSpeechMin(counts: HeardCounts): number | null {
  const speech = speechSamples(counts);
  if (speech < VOICE_MIN_SPEECH_SAMPLES) return null;
  return heardGaps(counts) / (speech / SAMPLE_RATE / 60);
}

/** How long a gap lasted on average, in ms; 0 without gaps. */
export function averageGapMs(counts: HeardCounts): number {
  const gaps = heardGaps(counts);
  return gaps > 0 ? (concealedOf(counts) / gaps / SAMPLE_RATE) * 1000 : 0;
}

/** The latest poll lost a stretch of speech long enough to hear on its own. */
function droppedOut(latest: HeardCounts): boolean {
  const { pollConcealedMs, pollConcealedPct } = VOICE_THRESHOLDS.unstable;
  const pct = concealedSpeechPct(latest, VOICE_MIN_POLL_SPEECH_SAMPLES);
  return pct !== null && pct >= pollConcealedPct && (concealedOf(latest) / SAMPLE_RATE) * 1000 >= pollConcealedMs;
}

/**
 * How a speaker sounded to a listener: the window's gaps and their length, and
 * a dropout in the latest poll; null with too little speech to tell and no
 * dropout either.
 */
export function streamLevel(stream: Pick<HeardStream, 'latest' | 'window'>): NetworkLevel | null {
  const { bad, unstable } = VOICE_THRESHOLDS;
  const dropout = droppedOut(stream.latest);
  const concealedPct = concealedSpeechPct(stream.window);
  const rate = gapsPerSpeechMin(stream.window);
  if (concealedPct === null || rate === null) return dropout ? 'unstable' : null;
  const longGaps = averageGapMs(stream.window) >= bad.longGapMs;
  if (concealedPct >= bad.concealedPct || (longGaps && concealedPct >= bad.longGapConcealedPct)) return 'bad';
  if (dropout || concealedPct >= unstable.windowConcealedPct) return 'unstable';
  return heardGaps(stream.window) >= unstable.minGaps && rate >= unstable.gapsPerSpeechMin ? 'unstable' : 'good';
}

/** Mouth to ear: each side's half of its round trip, the listener's jitter buffer and the codec; null without both round trips. */
export function mouthToEarMs(sender: VoiceReport | undefined, listener: VoiceReport): number | null {
  if (sender?.rttMs == null || listener.rttMs == null) return null;
  return sender.rttMs / 2 + listener.rttMs / 2 + (listener.jitterBufferMs ?? 0) + VOICE_CODEC_DELAY_MS;
}

export interface JudgedStream {
  listenerId: string;
  senderId: string;
  level: NetworkLevel;
  lossPct: number;
}

/**
 * Whose side each stream that sounds bad is on: a speaker most listeners hear
 * badly, a listener who hears most speakers badly, or both.
 */
export function blameStreams(
  judged: readonly JudgedStream[],
  uplinkLossPct: (peerId: string) => number
): { stream: JudgedStream; sender: boolean; listener: boolean }[] {
  // Most of a side's judged streams sounding bad; null when one stream cannot tell.
  const mostlyBad = (streams: JudgedStream[]): boolean | null =>
    streams.length < 2 ? null : streams.filter((stream) => stream.level !== 'good').length * 2 > streams.length;

  return judged
    .filter((stream) => stream.level !== 'good')
    .map((stream) => {
      const senderSide = mostlyBad(judged.filter((other) => other.senderId === stream.senderId));
      const listenerSide = mostlyBad(judged.filter((other) => other.listenerId === stream.listenerId));
      if (senderSide === null && listenerSide === null) {
        // Two people: the speaker's own line explains the gaps when it lost at least half of what the listener did.
        const sender = stream.lossPct > 0 && uplinkLossPct(stream.senderId) * 2 >= stream.lossPct;
        return { stream, sender, listener: !sender };
      }
      const sender = senderSide === true;
      // A pair that sounds bad while both sides sound fine elsewhere is what this listener hears.
      return { stream, sender, listener: listenerSide === true || !sender };
    });
}

/**
 * The verdict for every peer the reports name, speakers who sent none
 * included; null for a peer nothing was heard from or by.
 */
export function judgeVoice(reports: readonly VoiceReport[]): Map<string, VoiceVerdict | null> {
  const byPeer = new Map(reports.map((report) => [report.peerId, report]));
  const verdicts = new Map<string, VoiceVerdict | null>();
  const known = (peerId: string) => {
    if (!verdicts.has(peerId)) verdicts.set(peerId, null);
  };
  const blame = (peerId: string, level: NetworkLevel, cause: VoiceCause) => {
    const current = verdicts.get(peerId) ?? { level: 'good', cause: null };
    verdicts.set(peerId, worseVerdict(current, level === 'good' ? { level, cause: null } : { level, cause }));
  };

  const judged: JudgedStream[] = [];
  for (const listener of reports) {
    known(listener.peerId);
    for (const stream of listener.heard) {
      known(stream.senderId);
      const level = streamLevel(stream);
      if (level === null) continue;
      const { lost, packets } = stream.window;
      const lossPct = packets > 0 ? (Math.max(0, lost) / packets) * 100 : 0;
      judged.push({ listenerId: listener.peerId, senderId: stream.senderId, level, lossPct });
    }
  }

  for (const { listenerId, senderId } of judged) {
    blame(listenerId, 'good', 'hears_badly');
    blame(senderId, 'good', 'heard_badly');
  }
  for (const { stream, sender, listener } of blameStreams(judged, (peerId) => byPeer.get(peerId)?.uplinkLossPct ?? 0)) {
    if (sender) blame(stream.senderId, stream.level, 'heard_badly');
    if (listener) blame(stream.listenerId, stream.level, 'hears_badly');
  }

  for (const listener of reports) {
    for (const stream of listener.heard) {
      const sender = byPeer.get(stream.senderId);
      const delay = mouthToEarMs(sender, listener);
      // A short delay says nothing of how the call sounds, so only a long one counts.
      if (delay === null || !sender || delay < VOICE_THRESHOLDS.unstable.mouthToEarMs) continue;
      const senderShare = (sender.rttMs ?? 0) / 2;
      const listenerShare = (listener.rttMs ?? 0) / 2 + (listener.jitterBufferMs ?? 0);
      blame(senderShare > listenerShare ? sender.peerId : listener.peerId, 'unstable', 'delay');
    }
  }

  return verdicts;
}

/** The worse of two verdicts; at the same level the cause listed first in CAUSE_ORDER stands. */
function worseVerdict(a: VoiceVerdict, b: VoiceVerdict): VoiceVerdict {
  if (RANK[b.level] !== RANK[a.level]) return RANK[b.level] > RANK[a.level] ? b : a;
  if (!a.cause) return b;
  if (!b.cause) return a;
  return CAUSE_ORDER.indexOf(b.cause) < CAUSE_ORDER.indexOf(a.cause) ? b : a;
}
