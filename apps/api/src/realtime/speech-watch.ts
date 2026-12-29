// What the one-second speech watch (packages/shared/src/speech-watch.ts) would
// have shown each peer, summed into the minute beside the verdict it did see.
// Only recorded: nothing here reaches a client or changes the live verdict.

import type { VoicePoll } from '@voiceroom/shared/contracts/realtime';
import type { SpeechWatchStream } from '@voiceroom/shared/contracts/voice-measurements';
import type { NetworkLevel } from '@voiceroom/shared/contracts/rooms';
import { blameStreams, type JudgedStream, type VoiceVerdict } from '@voiceroom/shared/voice-quality';
import type { SpeechWatchMinute } from '@voiceroom/shared/voice-shadow';

/** Polls come every three seconds; an older one says nothing of now. */
const FRESH_MS = 4500;

interface HeardSpeech {
  senderId: string;
  level: NetworkLevel;
  vanished: boolean;
  lossPct: number;
}

/** A peer's part of the watch: its latest poll, whatever that poll could judge. */
export interface PeerSpeechWatch {
  at: number;
  uplinkLossPct: number;
  /** Null from a client without the watch. */
  heard: HeardSpeech[] | null;
}

type Peers = ReadonlyMap<string, { voice?: { speechWatch?: PeerSpeechWatch | undefined } | undefined }>;

const RANK: Record<NetworkLevel, number> = { good: 0, unstable: 1, bad: 2 };
const worse = (a: NetworkLevel, b: NetworkLevel) => (RANK[b] > RANK[a] ? b : a);
const percent = ({ packets, lost }: { packets: number; lost: number }) => (packets > 0 ? (lost / packets) * 100 : 0);

/** The poll as other peers' judgements read it. `skip` names speakers whose microphone was changing. */
export function readSpeechWatch(
  poll: Pick<VoicePoll, 'heard' | 'uplink' | 'diagnostics'>,
  at: number,
  skip: (peerId: string) => boolean
): PeerSpeechWatch & { streams: SpeechWatchStream[] | null } {
  const streams = poll.diagnostics?.speech?.filter(({ peerId, ticks }) => ticks > 0 && !skip(peerId)) ?? null;
  const heard = streams?.map(({ peerId, unstable, bad, vanished }): HeardSpeech => {
    const counts = poll.heard.find((stream) => stream.peerId === peerId);
    return {
      senderId: peerId,
      level: bad || vanished ? 'bad' : unstable ? 'unstable' : 'good',
      vanished: vanished > 0,
      lossPct: counts ? percent(counts) : 0
    };
  });
  return { at, uplinkLossPct: percent(poll.uplink), heard: heard ?? null, streams };
}

const newMinute = (): SpeechWatchMinute => {
  const levels = () => ({ good: 0, unstable: 0, bad: 0 });
  return {
    version: 1,
    ticks: 0,
    unstable: 0,
    bad: 0,
    vanished: 0,
    peakShortMs: 0,
    peakLongMs: 0,
    hearsBadly: 0,
    heardBadly: 0,
    compared: { good: levels(), unstable: levels(), bad: levels() }
  };
};

/** Sums the poll `peerId` just sent; `legacy` is the verdict its pill shows. */
export function noteSpeechWatch(
  minute: SpeechWatchMinute | undefined,
  peers: Peers,
  peerId: string,
  streams: readonly SpeechWatchStream[],
  legacy: VoiceVerdict | null,
  at: number
): SpeechWatchMinute | undefined {
  if (streams.length === 0) return minute;
  const result = minute ?? newMinute();
  for (const stream of streams) {
    result.ticks += stream.ticks;
    result.unstable += stream.unstable;
    result.bad += stream.bad;
    result.vanished += stream.vanished;
    result.peakShortMs = Math.max(result.peakShortMs, stream.peakShortMs);
    result.peakLongMs = Math.max(result.peakLongMs, stream.peakLongMs);
  }

  const watch = (id: string) => peers.get(id)?.voice?.speechWatch;
  const overdue = (id: string) => at - (watch(id)?.at ?? at) > FRESH_MS;
  const judged: JudgedStream[] = [];
  const vanished = new Set<string>();
  for (const listenerId of peers.keys()) {
    if (overdue(listenerId)) continue;
    for (const { senderId, level, lossPct, ...stream } of watch(listenerId)?.heard ?? []) {
      if (!peers.has(senderId)) continue;
      // No packet arrives from a vanished speaker, so the listener cannot count
      // the loss. One who stopped reporting too has lost its own line.
      const gone = stream.vanished && overdue(senderId);
      if (gone) vanished.add(senderId);
      judged.push({ listenerId, senderId, level, lossPct: gone ? 100 : lossPct });
    }
  }
  let level: NetworkLevel = 'good';
  let hears = false;
  let heard = false;
  for (const { stream, sender, listener } of blameStreams(judged, (id) =>
    vanished.has(id) ? 100 : (watch(id)?.uplinkLossPct ?? 0)
  )) {
    if (listener && stream.listenerId === peerId) hears = true;
    else if (sender && stream.senderId === peerId) heard = true;
    else continue;
    level = worse(level, stream.level);
  }
  if (hears) result.hearsBadly += 1;
  if (heard) result.heardBadly += 1;
  // The watch has no opinion on delay, so a verdict about delay is no disagreement.
  if (legacy && legacy.cause !== 'delay') result.compared[legacy.level][level] += 1;
  return result;
}
