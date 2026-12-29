// Recorded getStats samples replayed as 3 s polls: the counters come from the
// client's own functions (packages/call), the verdicts from the server's own
// room tracker (apps/api). Only the glue of stats.ts that walks a LiveKit room
// is repeated here, for one microphone stream each way.

import { registerHooks } from 'node:module';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { isRecord } from '@voiceroom/shared/guards';
import type { VoiceDiagnosticsPoll } from '@voiceroom/shared/contracts/voice-measurements';
import { createSpeechWatch, SPEECH_WATCH_INTERVAL_MS, type SpeechState } from '@voiceroom/shared/speech-watch';
import { noteVoiceReport, type VoicePeer } from '../../../apps/api/src/realtime/voice-track.ts';

export const POLL_MS = 3000;

// The call engine is written for a bundler: relative imports carry no extension.
registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context);
    } catch (error) {
      if (!specifier.startsWith('.')) throw error;
      return nextResolve(`${specifier}.ts`, context);
    }
  }
});

interface Stat {
  id: string;
  type: string;
  ssrc: number | undefined;
  timestamp: number | undefined;
  packetsReceived: number | undefined;
  lastPacketReceivedTimestamp: number | undefined;
  packetsLost: number | undefined;
  packetsSent: number | undefined;
  totalSamplesReceived: number | undefined;
  concealedSamples: number | undefined;
  silentConcealedSamples: number | undefined;
  concealmentEvents: number | undefined;
  jitterBufferDelay: number | undefined;
  jitterBufferEmittedCount: number | undefined;
  currentRoundTripTime: number | undefined;
}

interface Client {
  readRtcStats(report: { forEach(callback: (value: unknown) => void): void }): Map<string, Stat>;
  monotonicDelta(now: number | undefined, before: number | undefined): number | undefined;
  packetLossDelta(now: number | undefined, before: number | undefined): number;
  recoveryDelta(
    now: Stat,
    before: Stat,
    played: number | undefined,
    engine: 'browser'
  ): { concealedSamples: number; gaps: number } | undefined;
  createVoiceDiagnosticsCollector(): {
    collect(at: number, engine: 'browser', readings: unknown, native: undefined): VoiceDiagnosticsPoll;
  };
  observeDiagnosticAudio(readings: unknown, source: object, kind: 'microphone', report: Stat): void;
}

async function load(file: string): Promise<Record<string, unknown>> {
  const url = pathToFileURL(resolve(import.meta.dirname, '../../../packages/call/src/engine/media', file)).href;
  const module: unknown = await import(url);
  if (!isRecord(module)) throw new Error(`${file} is not a module`);
  return module;
}

const CLIENT_FUNCTIONS = [
  'readRtcStats',
  'monotonicDelta',
  'packetLossDelta',
  'recoveryDelta',
  'createVoiceDiagnosticsCollector',
  'observeDiagnosticAudio'
];

const isClient = (value: object): value is Client =>
  CLIENT_FUNCTIONS.every((name) => typeof Reflect.get(value, name) === 'function');

function checked(value: object): Client {
  if (!isClient(value)) throw new Error('the call engine no longer exports the functions the bench replays');
  return value;
}

const client = checked({
  ...(await load('rtc-stats.ts')),
  ...(await load('voice-interval.ts')),
  ...(await load('voice-diagnostics.ts'))
});

export interface Sample {
  /** Listener's audio clock, from the start of the speech. */
  atMs: number;
  /** getStats entries of the receiving and the sending connection. */
  listener: Record<string, unknown>[];
  speaker: Record<string, unknown>[];
}

export interface PollState {
  atMs: number;
  /** The listener's counters for the speaker's stream. */
  packets: number;
  lost: number;
  concealedMs: number;
  gaps: number;
  /** The old policy's verdict on each peer: what the listener's room shows. */
  listener: string;
  speaker: string;
  warning: boolean;
  /** The shadow policy called this poll of the listener's a speech episode. */
  shadow: boolean;
  /** Whether the shadow policy could judge the poll at all. */
  shadowMeasured: boolean;
}

const report = (entries: Record<string, unknown>[]) => client.readRtcStats(entries);
const find = (stats: Map<string, Stat>, type: string) => [...stats.values()].find((stat) => stat.type === type);

export interface WatchTick {
  atMs: number;
  state: SpeechState | null;
}

/** The one-second watch over the same samples, as the client runs it. */
export function replayWatch(samples: readonly Sample[], phaseMs: number): WatchTick[] {
  const judge = createSpeechWatch();
  const ticks: WatchTick[] = [];
  const start = (samples[0]?.atMs ?? 0) + phaseMs;
  const end = lastPacketMs(samples);
  let index = 0;
  for (let atMs = start; atMs <= end; atMs += SPEECH_WATCH_INTERVAL_MS) {
    while ((samples[index + 1]?.atMs ?? Infinity) <= atMs) index++;
    const now = find(report(samples[index]?.listener ?? []), 'inbound-rtp');
    ticks.push({ atMs, state: (now && judge(now)?.state) ?? null });
  }
  return ticks;
}

/** The recording ends by closing the speaker, which no policy should read as an outage. */
function lastPacketMs(samples: readonly Sample[]): number {
  const packets = (sample: Sample | undefined) =>
    find(report(sample?.listener ?? []), 'inbound-rtp')?.packetsReceived ?? 0;
  const total = packets(samples.at(-1));
  return samples.find((sample) => packets(sample) >= total)?.atMs ?? 0;
}

/** Base of the server clock; on a minute boundary. */
const EPOCH = 1_800_000_000_000;

/**
 * `uplinkAsSeen`: the speaker reports the loss its peer's RTCP told it about, as
 * a speaker losing its own uplink would. Otherwise its uplink is clean: the
 * loss sits between the server and the listener.
 */
export function replayPolls(samples: readonly Sample[], phaseMs: number, uplinkAsSeen: boolean): PollState[] {
  const speakerPeer: VoicePeer = { id: 'speaker' };
  const listenerPeer: VoicePeer = { id: 'listener' };
  const peers = new Map([speakerPeer, listenerPeer].map((peer) => [peer.id, peer]));
  const listenerDiagnostics = client.createVoiceDiagnosticsCollector();
  const speakerDiagnostics = client.createVoiceDiagnosticsCollector();
  const source = {};
  let before: Stat | undefined;
  let sentBefore: Stat | undefined;
  let remoteBefore: Stat | undefined;
  const polls: PollState[] = [];
  const end = samples.at(-1)?.atMs ?? 0;
  let index = 0;
  const first = (samples[0]?.atMs ?? 0) + phaseMs;
  for (let atMs = first; atMs <= end; atMs += POLL_MS) {
    while ((samples[index + 1]?.atMs ?? Infinity) <= atMs) index++;
    const sample = samples[index];
    if (!sample) break;
    const at = EPOCH + atMs + 60_000;

    const outbound = report(sample.speaker);
    const sent = find(outbound, 'outbound-rtp');
    const remote = find(outbound, 'remote-inbound-rtp');
    let uplinkPackets = 0;
    let uplinkLost = 0;
    if (sent && sentBefore) uplinkPackets = client.monotonicDelta(sent.packetsSent, sentBefore.packetsSent) ?? 0;
    if (remote && remoteBefore && uplinkPackets)
      uplinkLost = client.packetLossDelta(remote.packetsLost, remoteBefore.packetsLost);
    sentBefore = sent ?? sentBefore;
    remoteBefore = remote ?? remoteBefore;
    const rtt = find(outbound, 'candidate-pair')?.currentRoundTripTime;
    const rttMs = rtt === undefined ? null : Math.round(rtt * 1000);
    noteVoiceReport(
      peers,
      speakerPeer,
      {
        rttMs,
        jitterBufferMs: null,
        uplink: { packets: uplinkPackets, lost: uplinkAsSeen ? uplinkLost : 0 },
        transport: 'udp',
        heard: [],
        receiveEngine: 'browser',
        diagnostics: speakerDiagnostics.collect(atMs + 60_000, 'browser', new Map(), undefined)
      },
      at
    );

    const stats = report(sample.listener);
    const now = find(stats, 'inbound-rtp');
    const readings = new Map<object, Map<string, unknown>>();
    if (now) client.observeDiagnosticAudio(readings, source, 'microphone', now);
    const heard = { peerId: 'speaker', packets: 0, lost: 0, concealedSamples: 0, gaps: 0 };
    let jitterBufferMs: number | null = null;
    if (now && before) {
      const received = client.monotonicDelta(now.packetsReceived, before.packetsReceived);
      const lost = received === undefined ? 0 : client.packetLossDelta(now.packetsLost, before.packetsLost);
      const played = client.monotonicDelta(now.totalSamplesReceived, before.totalSamplesReceived);
      const recovery = client.recoveryDelta(now, before, played, 'browser');
      heard.packets = (received ?? 0) + lost;
      heard.lost = lost;
      heard.concealedSamples = recovery?.concealedSamples ?? 0;
      heard.gaps = recovery?.gaps ?? 0;
      const seconds = client.monotonicDelta(now.jitterBufferDelay, before.jitterBufferDelay);
      const emitted = client.monotonicDelta(now.jitterBufferEmittedCount, before.jitterBufferEmittedCount);
      if (seconds !== undefined && emitted) jitterBufferMs = Math.round((seconds / emitted) * 1000);
    }
    before = now;
    const minuteStart = Math.floor(at / 60_000) * 60_000;
    const candidatesBefore = listenerPeer.voice?.minutes.find((m) => m.at === minuteStart)?.shadow;
    const counted = { candidate: candidatesBefore?.candidate ?? 0, observed: candidatesBefore?.observed ?? 0 };
    noteVoiceReport(
      peers,
      listenerPeer,
      {
        rttMs,
        jitterBufferMs,
        uplink: { packets: 0, lost: 0 },
        transport: 'udp',
        heard: heard.packets || heard.concealedSamples || heard.gaps ? [heard] : [],
        receiveEngine: 'browser',
        diagnostics: listenerDiagnostics.collect(atMs + 60_000, 'browser', readings, undefined)
      },
      at
    );
    const shadow = listenerPeer.voice?.minutes.at(-1)?.shadow;
    const word = (peer: VoicePeer) => {
      const verdict = peer.voice?.verdict;
      if (!verdict) return 'none';
      return verdict.cause ? `${verdict.level}:${verdict.cause}` : verdict.level;
    };
    const warns = (peer: VoicePeer) => (peer.voice?.verdict?.level ?? 'good') !== 'good';
    polls.push({
      atMs,
      packets: heard.packets,
      lost: heard.lost,
      concealedMs: Math.round(heard.concealedSamples / 48),
      gaps: heard.gaps,
      listener: word(listenerPeer),
      speaker: word(speakerPeer),
      warning: warns(listenerPeer) || warns(speakerPeer),
      shadow: (shadow?.candidate ?? 0) > counted.candidate,
      shadowMeasured: (shadow?.observed ?? 0) > counted.observed
    });
  }
  return polls;
}
