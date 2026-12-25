// A room's voice as its peers' stats polls tell it (room.voice.report). Each
// poll says what one listener heard of each speaker since its previous poll;
// the server keeps the last VOICE_WINDOW_POLLS of them per speaker, judges the
// whole room from every listener's window (voice-quality.ts judgeVoice) and
// tells each peer whose verdict changed. The same verdict is what the admin
// panel shows live, and every stay sums its polls into minutes, written with
// the stay when it ends (voice_session_samples).

import { NativeVoiceOwnerFallbackCause } from '@voiceroom/shared/contracts/admission';
import { DESKTOP_PROCESS_TYPES, type DesktopMemory } from '@voiceroom/shared/contracts/desktop-telemetry';
import type {
  ClientCommands,
  CpuPoll,
  JoinTiming,
  NativeVoiceTelemetry,
  ReliefPoll
} from '@voiceroom/shared/contracts/realtime';
import { CPU_PRESSURES, type CpuPressure } from '@voiceroom/shared/contracts/rooms';
import {
  VOICE_WINDOW_POLLS,
  concealedSpeechPct,
  heardGaps,
  judgeVoice,
  type HeardCounts,
  type VoiceReport,
  type VoiceVerdict
} from '@voiceroom/shared/voice-quality';
import type {
  MemoryAggregate,
  MinuteCpu,
  StayEvent,
  StayEventKind,
  VoiceMinuteSample,
  WorstWindow
} from '../domains/rooms/voice-session.repository.ts';
import { Value } from 'typebox/value';
import { recordNativeVoice } from '../lib/metrics.ts';
import { createVoiceShadow, newShadowMinute } from '@voiceroom/shared/voice-shadow';
import { collectVoiceMinuteDiagnostics } from './voice-diagnostics.ts';
import { noteSpeechWatch, readSpeechWatch, type PeerSpeechWatch } from './speech-watch.ts';

type VoicePoll = ClientCommands['room.voice.report'];
type Uplink = VoiceMinuteSample['uplink'];

/** A poll older than this (three missed polls) no longer speaks for its listener: a hidden tab stops polling. */
export const VOICE_REPORT_STALE_MS = 10_000;
/** A stay keeps this many minutes (12 hours); past it the oldest go. */
export const VOICE_MINUTES_MAX = 720;
/** A stay keeps this many events; past it the oldest go. */
export const VOICE_EVENTS_MAX = 200;
const MINUTE_MS = 60_000;
/** Fewer measured polls than this say nothing of a delay: it settles over the first seconds of a call. */
const DELAY_MIN_POLLS = 3;
// RTCP may publish a real round trip only every 4–7 s. Three real samples
// need a wider window, while the last-receipt limit still expires stale RTT.
const RTT_LAST_RECEIPT_MS = 9000;
const RTT_SAMPLE_AGE_MS = 20_000;
/** A poll covers three seconds, so one heard this soon after a microphone changed can hold the change. */
const MIC_SETTLE_MS = 4000;

/** A peer's voice: its latest polls, its windows, the verdict and its minutes. */
export interface PeerVoice {
  /** When its latest poll came; null for a speaker known only from its listeners. */
  reportedAt: number | null;
  /** The last VOICE_WINDOW_POLLS polls' round trip and jitter buffer, the latest last. */
  rttPolls: { value: number; at: number }[];
  jitterBufferPolls: (number | null)[];
  /** Per speaker, the counts of the last VOICE_WINDOW_POLLS polls, the latest last. */
  heard: Map<string, HeardCounts[]>;
  uplink: Uplink[];
  verdict: VoiceVerdict | null;
  /** The verdict the peer's socket was last sent; undefined until one is. */
  told?: VoiceVerdict | null | undefined;
  /** Its minutes, oldest first, the running one last. */
  minutes: VoiceMinuteSample[];
  /** What its seat did, oldest first. */
  events: StayEvent[];
  /** How its join went, once its client has said. */
  joinTiming?: JoinTiming | undefined;
  /** The pressure its computer last reported; null where its client cannot tell. */
  cpuPressure: CpuPressure | null;
  /** Its latest poll was on the lighter noise suppression; the minutes and events keep that it ever was. */
  relieved: boolean;
  /** Polls repeat modern relief results through a reconnect. */
  reliefIds?: Set<string> | undefined;
  nativeVoice?: NativeVoiceTelemetry;
  /** When its microphone last went on or off. */
  micChangedAt?: number | undefined;
  shadow?: ReturnType<typeof createVoiceShadow> | undefined;
  speechWatch?: PeerSpeechWatch | undefined;
  /** How many others were in the room at its previous poll. */
  othersAtPoll?: number | undefined;
}

/** What the runtime needs of a room and its peers. */
export interface VoicePeer {
  id: string;
  voice?: PeerVoice | undefined;
}

/** A peer whose verdict changed, to be told. */
export interface VoiceChange<Peer> {
  peer: Peer;
  verdict: VoiceVerdict | null;
}

const NO_COUNTS: HeardCounts = { packets: 0, lost: 0, concealedSamples: 0, gaps: 0 };

const emptyVoice = (): PeerVoice => ({
  reportedAt: null,
  rttPolls: [],
  jitterBufferPolls: [],
  heard: new Map(),
  uplink: [],
  verdict: null,
  minutes: [],
  events: [],
  cpuPressure: null,
  relieved: false
});

const pushEvent = (voice: PeerVoice, event: StayEvent) => {
  voice.events.push(event);
  // Keep the one terminal fallback until this stay is written, even in a long call.
  if (voice.events.length > VOICE_EVENTS_MAX) {
    const oldest = voice.events[0]?.kind === 'native_fallback' ? 1 : 0;
    voice.events.splice(oldest, 1);
  }
};

/** Keeps something a peer's seat did with its stay: a screen or a camera going on or off. */
export function noteStayEvent(peer: VoicePeer, kind: StayEventKind, at: number): void {
  pushEvent((peer.voice ??= emptyVoice()), { at, kind });
}

/** A peer's microphone went on or off: see micChanging. */
export function noteMicChange(peer: VoicePeer, at: number): void {
  (peer.voice ??= emptyVoice()).micChangedAt = at;
}

const higherPressure = (a: CpuPressure | null, b: CpuPressure | null): CpuPressure | null => {
  if (!a || !b) return a ?? b;
  return CPU_PRESSURES.indexOf(a) >= CPU_PRESSURES.indexOf(b) ? a : b;
};

/** Sums a poll's computer into the minute and marks where it first overloaded or got relief. */
function noteCpu(voice: PeerVoice, minute: VoiceMinuteSample, poll: CpuPoll, at: number, legacy: boolean): void {
  const cpu: MinuteCpu = (minute.cpu ??= {
    appPctSum: 0,
    systemPctSum: 0,
    polls: 0,
    pressureMax: null,
    relieved: false
  });
  if (poll.appPct !== null && poll.systemPct !== null) {
    cpu.appPctSum += poll.appPct;
    cpu.systemPctSum += poll.systemPct;
    cpu.polls += 1;
  }
  cpu.pressureMax = higherPressure(cpu.pressureMax, poll.pressure);
  cpu.relieved ||= poll.relieved;
  if (poll.pressure === 'critical' && voice.cpuPressure !== 'critical') pushEvent(voice, { kind: 'cpu_critical', at });
  if (legacy && poll.relieved && !voice.relieved) pushEvent(voice, { kind: 'relieved_ns', at });
  voice.cpuPressure = poll.pressure;
  voice.relieved = poll.relieved;
}

function addMemorySample(aggregate: MemoryAggregate, mb: number): void {
  aggregate.mbSum += mb;
  aggregate.mbMax = Math.max(aggregate.mbMax, mb);
  aggregate.polls += 1;
}

function noteMemory(minute: VoiceMinuteSample, poll: DesktopMemory): void {
  const memory = (minute.memory ??= { mbSum: 0, mbMax: 0, polls: 0 });
  addMemorySample(memory, poll.totalMb);
  if (!poll.byType) return;
  const byType = (memory.byType ??= {});
  for (const type of DESKTOP_PROCESS_TYPES) {
    const mb = poll.byType[type];
    if (mb !== undefined) addMemorySample((byType[type] ??= { mbSum: 0, mbMax: 0, polls: 0 }), mb);
  }
}

export function noteStayRelief(peer: VoicePeer, relief: ReliefPoll[], at: number): void {
  if (relief.length === 0) return;
  const voice = (peer.voice ??= emptyVoice());
  const seen = (voice.reliefIds ??= new Set());
  for (const { id, kind, outcome } of relief) {
    if (seen.has(id) || seen.size >= VOICE_EVENTS_MAX) continue;
    seen.add(id);
    pushEvent(voice, { at, kind: 'relief', reliefKind: kind, outcome });
  }
}

export function noteStayNativeVoice(peer: VoicePeer, report: NativeVoiceTelemetry, at: number): void {
  const voice = (peer.voice ??= emptyVoice());
  const seen = (voice.nativeVoice ??= {});
  const started = !seen.started && (report.started || report.handedOff);
  const handedOff = !seen.handedOff && report.handedOff;
  const fallback = seen.fallback ? undefined : report.fallback;
  // A cause this build does not know leaves the approximate reason.
  const reason = fallback && (Value.Check(NativeVoiceOwnerFallbackCause, report.cause) ? report.cause : fallback);
  if (started) seen.started = true;
  if (handedOff) seen.handedOff = true;
  if (fallback && reason) {
    seen.fallback = fallback;
    pushEvent(voice, { at, kind: 'native_fallback', reason, ...(report.code && { code: report.code }) });
  }
  recordNativeVoice({ ...(started && { started }), ...(handedOff && { handedOff }), ...(reason && { reason }) });
}

const sameVerdict = (a: VoiceVerdict | null | undefined, b: VoiceVerdict | null) =>
  a !== undefined && a?.level === b?.level && a?.cause === b?.cause;

const keepLast = (items: unknown[]) => {
  if (items.length > VOICE_WINDOW_POLLS) items.splice(0, items.length - VOICE_WINDOW_POLLS);
};

/**
 * What most of the latest polls measured at least: over five, three of them.
 * A single spike of a round trip or a buffer is not a long delay, as Twilio's
 * voice SDK reads each of its warnings over three of its last five samples.
 * The round trip is measured every poll, so too few polls mean the call has only
 * begun; the buffer only while someone speaks, so one reading has to do.
 */
function settled(polls: readonly (number | null)[], minPolls: number): number | null {
  const measured = polls.filter((value) => value !== null).sort((a, b) => a - b);
  if (measured.length < minPolls) return null;
  return measured[Math.floor((measured.length - 1) / 2)] ?? null;
}

function settledRtt(voice: PeerVoice, at: number): number | null {
  const latest = voice.rttPolls.at(-1);
  if (latest && at - latest.at >= RTT_LAST_RECEIPT_MS) voice.rttPolls = [];
  else voice.rttPolls = voice.rttPolls.filter((sample) => at - sample.at < RTT_SAMPLE_AGE_MS);
  return settled(
    voice.rttPolls.map((sample) => sample.value),
    DELAY_MIN_POLLS
  );
}

/**
 * A speaker's microphone went on or off within the poll. LiveKit stops forwarding
 * a muted microphone, and its listeners' receivers make up its last moment, with
 * nothing wrong on any line. While it stays off nothing is made up (those events
 * are silence, which heardGaps drops), so only the change itself is skipped, and a
 * `muted` left over from before a reconnect never hides a voice breaking up.
 */
const micChanging = (sender: VoicePeer, at: number) => {
  const changedAt = sender.voice?.micChangedAt;
  return changedAt !== undefined && at - changedAt < MIC_SETTLE_MS;
};

/** Keeps the worst of the windows a minute saw of any one speaker, each number on its own. */
function worseWindow(worst: WorstWindow | undefined, window: HeardCounts): WorstWindow | undefined {
  const concealedPct = concealedSpeechPct(window);
  if (concealedPct === null) return worst;
  return {
    concealedPct: Math.max(worst?.concealedPct ?? 0, concealedPct),
    gaps: Math.max(worst?.gaps ?? 0, heardGaps(window))
  };
}

/** The running minute of a stay at `at`, started when the clock passed into a new one. */
function minuteOf(voice: PeerVoice, at: number): VoiceMinuteSample {
  const start = Math.floor(at / MINUTE_MS) * MINUTE_MS;
  const last = voice.minutes.at(-1);
  if (last && last.at >= start) return last;
  const minute: VoiceMinuteSample = {
    at: start,
    polls: { good: 0, unstable: 0, bad: 0 },
    heard: { ...NO_COUNTS },
    heardBy: { ...NO_COUNTS },
    rttMsSum: 0,
    rttPolls: 0,
    jitterBufferMsSum: 0,
    jitterBufferPolls: 0,
    uplink: { packets: 0, lost: 0 },
    mic: { expectedMs: 0, deliveredMs: 0, contextMs: 0, reopens: 0, replacements: 0 },
    transport: null
  };
  voice.minutes.push(minute);
  if (voice.minutes.length > VOICE_MINUTES_MAX) voice.minutes.shift();
  return minute;
}

function addCounts(total: HeardCounts, counts: HeardCounts): HeardCounts {
  total.packets += counts.packets;
  total.lost += counts.lost;
  total.concealedSamples += counts.concealedSamples;
  total.gaps += counts.gaps;
  return total;
}

/** The listener's report as judgeVoice reads it, over the speakers still in the room. */
function reportOf(
  peer: VoicePeer & { voice: PeerVoice },
  inRoom: (peerId: string) => boolean,
  at: number
): VoiceReport {
  const { voice } = peer;
  const uplink = voice.uplink.reduce(
    (total, poll) => ({ packets: total.packets + poll.packets, lost: total.lost + poll.lost }),
    {
      packets: 0,
      lost: 0
    }
  );
  return {
    peerId: peer.id,
    rttMs: settledRtt(voice, at),
    jitterBufferMs: settled(voice.jitterBufferPolls, 1),
    uplinkLossPct: uplink.packets > 0 ? (uplink.lost / uplink.packets) * 100 : null,
    heard: [...voice.heard]
      .filter(([senderId]) => inRoom(senderId))
      .map(([senderId, polls]) => ({
        senderId,
        latest: polls.at(-1) ?? NO_COUNTS,
        window: polls.reduce(addCounts, { ...NO_COUNTS })
      }))
  };
}

/**
 * Takes `peer`'s poll, heard at `at`, into the room's windows and minutes and
 * judges the room again; answers the peers whose verdict changed.
 */
export function noteVoiceReport<Peer extends VoicePeer>(
  peers: ReadonlyMap<string, Peer>,
  peer: Peer,
  poll: Pick<
    VoicePoll,
    | 'rttMs'
    | 'rttUnchanged'
    | 'jitterBufferMs'
    | 'uplink'
    | 'transport'
    | 'heard'
    | 'receiveEngine'
    | 'nativeHeard'
    | 'diagnostics'
    | 'mic'
    | 'cpu'
    | 'memory'
    | 'joinTiming'
    | 'windowState'
    | 'playout'
    | 'relief'
  >,
  at: number,
  collectStay = true
): VoiceChange<Peer>[] {
  const voice = (peer.voice ??= emptyVoice());
  if (collectStay && poll.joinTiming) voice.joinTiming = poll.joinTiming;
  const minute = collectStay ? minuteOf(voice, at) : null;

  // A speaker the poll does not name sent nothing since the previous one, and
  // one whose microphone was changing said nothing we can judge. Only here, poll
  // by poll, can the events spent on silence be told from gaps.
  const polled = new Map<string, HeardCounts>();
  for (const { peerId, ...counts } of poll.heard) {
    const sender = peers.get(peerId);
    if (peerId !== peer.id && sender && !polled.has(peerId)) {
      polled.set(peerId, micChanging(sender, at) ? NO_COUNTS : { ...counts, gaps: heardGaps(counts) });
    }
  }
  for (const senderId of voice.heard.keys()) if (!polled.has(senderId)) polled.set(senderId, NO_COUNTS);
  for (const [senderId, counts] of polled) {
    const polls = voice.heard.get(senderId) ?? [];
    polls.push(counts);
    keepLast(polls);
    if (!peers.has(senderId) || polls.every((counts) => counts.packets === 0)) voice.heard.delete(senderId);
    else voice.heard.set(senderId, polls);
    if (!minute || counts === NO_COUNTS) continue;
    addCounts(minute.heard, counts);
    const window = polls.reduce(addCounts, { ...NO_COUNTS });
    minute.worstHeard = worseWindow(minute.worstHeard, window);
    const sender = peers.get(senderId);
    if (!sender) continue;
    const senderMinute = minuteOf((sender.voice ??= emptyVoice()), at);
    addCounts(senderMinute.heardBy, counts);
    senderMinute.worstHeardBy = worseWindow(senderMinute.worstHeardBy, window);
  }

  voice.uplink.push({ ...poll.uplink });
  keepLast(voice.uplink);
  // An explicit unknown resets settlement; unchanged merely ages real samples.
  settledRtt(voice, at);
  if (poll.rttMs === null && poll.rttUnchanged !== true) voice.rttPolls = [];
  else if (poll.rttMs !== null) {
    voice.rttPolls.push({ value: poll.rttMs, at });
    keepLast(voice.rttPolls);
  }
  voice.jitterBufferPolls.push(poll.jitterBufferMs);
  keepLast(voice.jitterBufferPolls);
  voice.reportedAt = at;
  // A native poll totals every microphone it hears, at most one per other peer.
  // One who left since the previous poll can still be part of the total.
  const others = peers.size - 1;
  const nativeStreams = Math.max(1, others, voice.othersAtPoll ?? 0);
  voice.othersAtPoll = others;
  if (minute) {
    const diagnostics = collectVoiceMinuteDiagnostics(minute.diagnostics, poll);
    if (diagnostics) minute.diagnostics = diagnostics;
    if (poll.rttMs !== null) {
      minute.rttMsSum += poll.rttMs;
      minute.rttPolls += 1;
    }
    if (poll.jitterBufferMs !== null) {
      minute.jitterBufferMsSum += poll.jitterBufferMs;
      minute.jitterBufferPolls += 1;
    }
    minute.uplink.packets += poll.uplink.packets;
    minute.uplink.lost += poll.uplink.lost;
    if (poll.mic) {
      minute.mic.expectedMs += poll.mic.expectedMs;
      minute.mic.deliveredMs += poll.mic.deliveredMs;
      minute.mic.contextMs += poll.mic.contextMs;
      minute.mic.reopens += poll.mic.reopens;
      minute.mic.replacements += poll.mic.replacements;
    }
    minute.transport = poll.transport ?? minute.transport;
    if (poll.receiveEngine) minute.receiveEngine = poll.receiveEngine;
    if (poll.receiveEngine === 'native' && poll.nativeHeard) {
      const counts = (minute.nativeHeard ??= { concealedSamples: 0, gaps: 0 });
      counts.concealedSamples += poll.nativeHeard.concealedSamples;
      counts.gaps += heardGaps(poll.nativeHeard);
    }
    if (poll.cpu) noteCpu(voice, minute, poll.cpu, at, poll.relief === undefined);
    if (poll.memory) noteMemory(minute, poll.memory);
    if (poll.windowState) {
      const counts = (minute.windowPolls ??= { visible: 0, hidden: 0, covered: 0 });
      counts[poll.windowState] += 1;
    }
    if (poll.playout) {
      const playout = (minute.playout ??= { totalSeconds: 0, synthesizedSeconds: 0, events: 0 });
      playout.totalSeconds += poll.playout.totalSeconds;
      playout.synthesizedSeconds += Math.min(poll.playout.synthesizedSeconds, poll.playout.totalSeconds);
      playout.events += poll.playout.events;
    }
    if (poll.relief) noteStayRelief(peer, poll.relief, at);
  }

  const { streams: speech, ...speechWatch } = readSpeechWatch(poll, at, (peerId) => {
    const sender = peers.get(peerId);
    return peerId === peer.id || !sender || micChanging(sender, at);
  });
  voice.speechWatch = speechWatch;

  const changes = judgeRoom(peers, at);
  if (minute) {
    const mic = poll.diagnostics?.microphone;
    const source = poll.receiveEngine === 'native' ? poll.diagnostics?.native : mic;
    const observe = (voice.shadow ??= createVoiceShadow());
    observe((minute.shadow ??= newShadowMinute()), {
      at,
      legacy: voice.verdict,
      heard: [...polled.values()],
      discontinuous:
        !!poll.diagnostics &&
        (poll.diagnostics.continuity !== 'continuous' || !source?.measured || source.discontinuous > 0),
      concealmentAvailable:
        mic?.values.concealedSamples !== undefined &&
        (mic.values.concealedSamples === 0 || mic.values.silentConcealedSamples !== undefined),
      ...(poll.receiveEngine === 'native'
        ? { native: poll.nativeHeard ? { ...poll.nativeHeard, streams: nativeStreams } : null }
        : {}),
      captureInterrupted: !!(poll.mic?.reopens || poll.mic?.replacements),
      outputInterrupted: (poll.playout?.synthesizedSeconds ?? 0) > 0
    });
    const watch = noteSpeechWatch(minute.shadow.watch, peers, peer.id, speech ?? [], voice.verdict, at);
    if (watch) minute.shadow.watch = watch;
  }
  if (minute && voice.verdict) {
    minute.polls[voice.verdict.level] += 1;
    if (voice.verdict.cause) {
      minute.causes ??= { heard_badly: 0, hears_badly: 0, delay: 0 };
      minute.causes[voice.verdict.cause] += 1;
    }
  }
  return changes;
}

/** Judges the room from the fresh polls of its peers; answers the peers whose verdict changed. */
function judgeRoom<Peer extends VoicePeer>(
  peers: ReadonlyMap<string, Peer>,
  at: number,
  notify = true
): VoiceChange<Peer>[] {
  const reports: VoiceReport[] = [];
  for (const peer of peers.values()) {
    const voice = peer.voice;
    if (voice) settledRtt(voice, at);
    if (voice?.reportedAt == null || at - voice.reportedAt > VOICE_REPORT_STALE_MS) continue;
    reports.push(reportOf({ id: peer.id, voice }, (peerId) => peers.has(peerId), at));
  }
  const verdicts = judgeVoice(reports);
  const changes: VoiceChange<Peer>[] = [];
  for (const peer of peers.values()) {
    const verdict = verdicts.get(peer.id) ?? null;
    if (!peer.voice && !verdict) continue;
    const voice = (peer.voice ??= emptyVoice());
    voice.verdict = verdict;
    if (!notify) continue;
    if (sameVerdict(voice.told, verdict)) continue;
    voice.told = verdict;
    changes.push({ peer, verdict });
  }
  return changes;
}

/** Re-evaluate at the query clock: receipt/sample expiry must precede an admin read too. */
export function refreshVoice<Peer extends VoicePeer>(peers: ReadonlyMap<string, Peer>, at: number): void {
  judgeRoom(peers, at, false);
}

/** A rejoining peer keeps its minutes; its new socket is told the verdict afresh. */
export function rejoinedVoice(voice: PeerVoice | undefined): PeerVoice | undefined {
  return voice && { ...voice, rttPolls: [], told: undefined, shadow: undefined, speechWatch: undefined };
}

/** The verdict on a peer's voice now; null while nothing was heard from or by it. */
export const currentVoice = (peer: VoicePeer): VoiceVerdict | null => peer.voice?.verdict ?? null;
