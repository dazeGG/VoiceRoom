// The one-second speech watch over everyone's microphone, between two stats
// polls. A poll of three seconds is too coarse to tell one lost word from
// scattered loss nobody hears, or a speaker who vanished from a pause.

import type { SpeechWatchStream } from '@voiceroom/shared/contracts/voice-measurements';
import { createSpeechWatch, SPEECH_WATCH_INTERVAL_MS } from '@voiceroom/shared/speech-watch';
import { state } from '../core/room-runtime.store';
import { createLogger, errorContext } from '../diagnostics';
import { readRtcStats } from '../media/rtc-stats';
import { isMicrophonePublication } from '../services/livekit/publication-kinds';

const log = createLogger('room:speech-poll');
const MAX_STREAMS = 64;

type Watch = { peerId: string; source: object; judge: ReturnType<typeof createSpeechWatch> };

let timer = 0;
let generation = 0;
let reading = false;
let isNative = () => false;
/** By track: a replaced track is a new stream with its own counters. */
let watches = new Map<object, Watch>();
let tallies = new Map<string, SpeechWatchStream>();

export function startSpeechPoll(nativeReceive: () => boolean): void {
  if (timer) return;
  isNative = nativeReceive;
  timer = window.setInterval(() => {
    if (reading) return;
    const started = generation;
    reading = true;
    readSpeech()
      .catch((error: unknown) => log.warn('speech watch unavailable', errorContext(error)))
      .finally(() => {
        if (started === generation) reading = false;
      });
  }, SPEECH_WATCH_INTERVAL_MS);
}

export function stopSpeechPoll(): void {
  if (timer) window.clearInterval(timer);
  timer = 0;
  resetSpeechPoll();
}

export function resetSpeechPoll(): void {
  generation += 1;
  reading = false;
  watches = new Map();
  tallies = new Map();
}

/** What was judged since the last take; undefined when nothing was. */
export function takeSpeechPoll(): SpeechWatchStream[] | undefined {
  const streams = [...tallies.values()].slice(0, MAX_STREAMS);
  tallies = new Map();
  return streams.length > 0 ? streams : undefined;
}

async function readSpeech(): Promise<void> {
  if (!state.joined || isNative()) {
    watches = new Map();
    return;
  }
  const started = generation;
  const microphones = [...state.peers].flatMap(([peerId, peer]) =>
    [...(peer.livekitParticipant?.audioTrackPublications?.values() ?? [])]
      .filter(isMicrophonePublication)
      .map((publication) => ({ peerId, publication, track: publication.track }))
  );
  // Nothing is sent of a muted or a switched off microphone; its watch starts afresh afterwards.
  const audible = ({ publication, track }: (typeof microphones)[number]) =>
    !!track && publication.track === track && !publication.isMuted && publication.isEnabled !== false;

  // One track can be listed under two publications while it is replaced.
  const unique = new Map(microphones.filter(audible).map((microphone) => [microphone.track, microphone]));

  const next = new Map<object, Watch>();
  await Promise.all(
    [...unique.values()].map(async (microphone) => {
      const { peerId, track } = microphone;
      if (!track) return;
      const stats = readRtcStats(await track.getRTCStatsReport?.().catch(() => undefined));
      if (started !== generation || !audible(microphone) || !state.peers.has(peerId)) return;
      const report = [...stats.values()].find(
        (stat) => stat.type === 'inbound-rtp' && (stat.kind ?? stat.mediaType) === 'audio'
      );
      if (!report) return;
      const source = track.receiver ?? track;
      const known = watches.get(track);
      const watch =
        known?.peerId === peerId && known.source === source ? known : { peerId, source, judge: createSpeechWatch() };
      next.set(track, watch);
      const judged = watch.judge(report);
      if (judged) tally(peerId, judged);
    })
  );
  if (started === generation) watches = next;
}

function tally(peerId: string, { state: level, shortMs, longMs }: NonNullable<ReturnType<Watch['judge']>>): void {
  const stream = tallies.get(peerId) ?? {
    peerId,
    ticks: 0,
    unstable: 0,
    bad: 0,
    vanished: 0,
    peakShortMs: 0,
    peakLongMs: 0
  };
  stream.ticks += 1;
  if (level !== 'good') stream[level] += 1;
  stream.peakShortMs = Math.min(10_000, Math.max(stream.peakShortMs, shortMs));
  stream.peakLongMs = Math.min(10_000, Math.max(stream.peakLongMs, longMs));
  tallies.set(peerId, stream);
}
