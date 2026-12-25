import { hasOwnerPlayout, takeOwnerPlayoutDeltas } from '../media/native-playout-stats';
import { getCallPorts, getInstalledCallPorts } from '../ports';
import { PEER_LATENCY_INTERVAL_MS } from '../core/config';
import { state } from '../core/room-runtime.store';
import { currentReceivePath } from '../core/native-receive-route';
import { findFirstLocalPublication, findLocalMicrophonePublication } from '../services/livekit-service';
import { isMicrophonePublication, isScreenAudioPublication } from '../services/livekit/publication-kinds';
import {
  counterGrowth,
  isActiveCandidatePair,
  readRtcStats,
  type RtcStat,
  type RtcStatsSource
} from '../media/rtc-stats';
import { monotonicDelta, packetLossDelta, recoveryDelta } from '../media/voice-interval';
import { isRecord } from '@voiceroom/shared/guards';
import type { CpuPoll, HeardPoll, NativeHeardPoll, PlayoutPoll } from '@voiceroom/shared/contracts/realtime';
import type { VoiceDiagnosticAudio } from '@voiceroom/shared/contracts/voice-measurements';
import {
  createVoiceDiagnosticsCollector,
  observeDiagnosticAudio,
  type DiagnosticReadings
} from '../media/voice-diagnostics';
import type { DesktopMemory } from '@voiceroom/shared/contracts/desktop-telemetry';
import { parseDesktopMemory } from '../desktop-load';
import { takeJoinTiming } from './join-timing';
import {
  isCpuRelieved,
  recordLoadCounts,
  recordNetworkSample,
  recordPollCounts,
  type LoadCounts,
  type PollCounts
} from './call-quality';
import { currentCpuPressure, isSystemBusy, noteCallStrain, type StrainCounts } from './call-strain';
import { createLossWindow } from './loss-window';
import { resetSpeechPoll, startSpeechPoll, stopSpeechPoll, takeSpeechPoll } from './speech-poll';
import { noteMicSend, takeMicPoll, type MicReading } from './mic-send';
import {
  getMicrophoneCaptureDiagnostics,
  getMicrophoneProcessors,
  isMicrophoneProcessingIdle
} from '../services/microphone-service';
import { noteCaptureHealth, processingReliefForPoll } from './capture-diagnostics';
import {
  isNativeVoiceReceiving,
  nativeVoiceTelemetryForReport,
  takeNativeVoiceDeltas
} from '../services/native-voice-receive';

import { createLogger, errorContext } from '../diagnostics';

const log = createLogger('room:stats');

let peerLatencyTimer = 0;
let pollGeneration = 0;
let pendingPoll: (() => boolean) | null = null;
const voiceDiagnostics = createVoiceDiagnosticsCollector();

const receivesNatively = () => hasOwnerPlayout() || isNativeVoiceReceiving();

export function startPeerLatencyStats(): void {
  if (peerLatencyTimer) return;

  startSpeechPoll(receivesNatively);
  updatePeerLatencyStats().catch((error: unknown) => log.warn('peer latency unavailable', errorContext(error)));
  peerLatencyTimer = window.setInterval(() => {
    updatePeerLatencyStats().catch((error: unknown) => log.warn('peer latency unavailable', errorContext(error)));
  }, PEER_LATENCY_INTERVAL_MS);
}

export function stopPeerLatencyStats(): void {
  if (peerLatencyTimer) window.clearInterval(peerLatencyTimer);
  peerLatencyTimer = 0;
  stopSpeechPoll();
  resetPeerLatencyBaselines();
}

/** A replaced transport can reuse its receiver objects and stats IDs. */
export function resetPeerLatencyBaselines(): void {
  pollGeneration += 1;
  pendingPoll = null;
  lastSeat = undefined;
  voiceDiagnostics.reset();
  resetSpeechPoll();
  previousInbound = new Map();
  previousPlayout = null;
  previousOutbound = null;
  previousChecks = null;
  previousRtt = null;
  lastFreshRtt = null;
  reportedRttMs = null;
  rttUnchanged = false;
  state.localPingMs = null;
  lastMicSourceAvailable = false;
  lastMicUpstreamPaused = null;
  lastStatsReadMs = 0;
  lastStatsReceivedAt = null;
  previousVideo = new Map();
  previousLoad = null;
  inboundLoss.reset();
  outboundLoss.reset();
}

type PollSeat = Pick<typeof state, 'roomId' | 'peerId' | 'sessionToken' | 'livekitRoom'>;
let lastSeat: PollSeat | undefined;

async function updatePeerLatencyStats(): Promise<void> {
  if (!state.joined || pendingPoll?.()) return;

  const { roomId, peerId, sessionToken, livekitRoom, localMicPublication } = state;
  if (
    lastSeat &&
    (lastSeat.roomId !== roomId ||
      lastSeat.peerId !== peerId ||
      lastSeat.sessionToken !== sessionToken ||
      lastSeat.livekitRoom !== livekitRoom)
  )
    resetPeerLatencyBaselines();
  lastSeat = { roomId, peerId, sessionToken, livekitRoom };
  const generation = pollGeneration;
  const receivePath = currentReceivePath();
  const native = receivesNatively();
  const publication = localMicPublication || findLocalMicrophonePublication() || findFirstLocalPublication();
  const track = publication?.track;
  const sender = track?.sender;
  const isCurrent = () =>
    generation === pollGeneration &&
    state.joined &&
    state.roomId === roomId &&
    state.peerId === peerId &&
    state.sessionToken === sessionToken &&
    state.livekitRoom === livekitRoom &&
    currentReceivePath() === receivePath &&
    state.localMicPublication === localMicPublication &&
    (state.localMicPublication || findLocalMicrophonePublication() || findFirstLocalPublication()) === publication &&
    publication?.track === track &&
    track?.sender === sender;
  // A replaced room or sender may start polling even if its old read never settles.
  pendingPoll = isCurrent;
  const pollStartedAt = performance.now();
  try {
    const outbound = await updateLocalLiveKitLatency(isCurrent);
    if (!isCurrent()) return;
    const inbound = await updateInboundAudioStats(isCurrent, native, receivePath);
    if (!isCurrent()) return;
    const video = await readVideoStrain(isCurrent);
    if (!isCurrent()) return;
    const load = await readDesktopLoad(isCurrent);
    if (!isCurrent()) return;
    const sample = { ...state.localNetwork, rttMs: reportedRttMs };
    recordNetworkSample(sample);
    recordPollCounts({ ...inbound, ...outbound });
    noteCallStrain({ ...inbound, ...video });
    recordLoadCounts(load);
    postVoicePoll(inbound, outbound, load, pollStartedAt);
  } finally {
    if (pendingPoll === isCurrent) pendingPoll = null;
  }
}

// The longest round trip a poll reports; past it the link is gone anyway.
const MAX_REPORTED_MS = 600_000;
let lastMicSourceAvailable = false;
let lastMicUpstreamPaused: boolean | null = null;
let lastStatsReadMs = 0;
let lastStatsReceivedAt: number | null = null;

/** How the computer did over the poll, including explicit unknown pressure. */
function cpuPoll(load: LoadCounts): CpuPoll | null {
  const pressure = currentCpuPressure();
  const measured = load.systemTotalMs > 0;
  // After a switch every poll speaks, so the server also hears of the way back.
  if (!measured && pressure === undefined && !isCpuRelieved()) return null;
  const percent = (ms: number) => (measured ? Math.min(100, (ms / load.systemTotalMs) * 100) : null);
  return {
    appPct: percent(load.appCpuMs),
    systemPct: percent(load.systemBusyMs),
    pressure: pressure ?? null,
    relieved: state.noiseMode === 'auto' && state.autoNoiseRelieved
  };
}

/** The poll as the server judges the room from it (room.voice.report); it answers with room.voice.quality. */
function postVoicePoll(inbound: InboundCounts, outbound: OutboundCounts, load: PollLoad, pollStartedAt: number): void {
  const report = (ms: number | null) => (ms === null ? null : Math.min(MAX_REPORTED_MS, Math.max(0, ms)));
  const mic = takeMicPoll();
  const capture = getMicrophoneCaptureDiagnostics();
  noteCaptureHealth({
    generation: pollGeneration,
    expectedMs: mic?.expectedMs ?? 0,
    deliveredMs: mic?.deliveredMs ?? 0,
    contextMs: mic?.contextMs ?? 0,
    ...capture,
    intent:
      state.microphoneMode === 'push-to-talk' && state.muted && !state.outputMuted
        ? 'ptt-idle'
        : state.muted || state.outputMuted
          ? 'owned-mute'
          : 'active',
    upstreamPaused: lastMicUpstreamPaused,
    sourceAvailable: lastMicSourceAvailable,
    statsReadMs: lastStatsReadMs,
    ageMs: lastStatsReceivedAt === null ? null : Math.max(0, performance.now() - lastStatsReceivedAt)
  });
  const joinTiming = takeJoinTiming();
  const cpu = cpuPoll(load);
  const nativeVoice = nativeVoiceTelemetryForReport();
  const diagnostics = voiceDiagnostics.collect(
    pollStartedAt,
    inbound.receiveEngine,
    inbound.diagnosticReadings,
    inbound.nativeDiagnostics
  );
  const speech = takeSpeechPoll();
  const nativeHeard = inbound.nativeHeard;
  const { platform, transport, feedback } = getCallPorts();
  transport.realtime.reportPoll({
    roomId: state.roomId,
    peerId: state.peerId,
    sessionToken: state.sessionToken,
    rttMs: report(reportedRttMs),
    ...(rttUnchanged ? { rttUnchanged: true } : {}),
    jitterBufferMs: report(inbound.jitterBufferMs),
    receiveEngine: inbound.receiveEngine,
    ...(nativeHeard && { nativeHeard }),
    diagnostics: speech && inbound.receiveEngine === 'browser' ? { ...diagnostics, speech } : diagnostics,
    ...(nativeVoice && { nativeVoice }),
    uplink: { packets: outbound.outboundPackets, lost: outbound.outboundLost },
    transport: state.localNetwork.transport,
    heard: inbound.heard,
    windowState: platform.windowState?.() ?? (platform.isVisible() ? 'visible' : 'hidden'),
    ...(cpu ? { cpu } : {}),
    ...(load.memory ? { memory: load.memory } : {}),
    relief: processingReliefForPoll(),
    ...(inbound.playout ? { playout: inbound.playout } : {}),
    ...(mic ? { mic } : {}),
    ...(joinTiming ? { joinTiming } : {})
  });
  feedback.recordPoll?.({
    receiveEngine: inbound.receiveEngine,
    rttMs: rttUnchanged || reportedRttMs === null ? null : report(Math.round(reportedRttMs)),
    jitterBufferMs: report(inbound.jitterBufferMs),
    uplink: outbound.outboundPackets > 0 ? { packets: outbound.outboundPackets, lost: outbound.outboundLost } : null,
    mic: mic && mic.expectedMs > 0 ? { expectedMs: mic.expectedMs, deliveredMs: mic.deliveredMs } : null
  });
}

/**
 * The microphone's way to its encoder, read from its own sender. Nothing while
 * it is muted (its capture is suspended on purpose), while the connection is
 * not up, or where the browser does not count it: a count that never moved
 * says nothing, so a browser without it is never taken for a stalled microphone.
 */
function readMicSend(stats: Map<string, RtcStat>): MicReading | null {
  const publication = state.localMicPublication;
  if (!publication || state.voiceConnection !== 'connected' || isMicrophoneProcessingIdle()) return null;
  const context = getMicrophoneProcessors(state.micProcessor)[0]?.context;
  if (!context || context.state === 'closed') return null;
  const reports = [...stats.values()];
  const source = reports.find((report) => report.type === 'media-source' && report.kind === 'audio');
  // A sender without its track has no media-source; the rest of the report still has the clock.
  const atMs = source?.timestamp ?? reports.find((report) => report.timestamp !== undefined)?.timestamp;
  if (atMs === undefined) return null;
  return {
    atMs,
    deliveredSeconds: source?.totalSamplesDuration ?? 0,
    contextSeconds: context.currentTime,
    upstreamPaused: publication.track?.isUpstreamPaused === true
  };
}

// An interval needs adjacent readings of the same stream on the same receiver and track.
type InboundTrack = { peerId: string; track: object; receivePath: number | null; reports: Map<string, RtcStat> };
let previousInbound = new Map<object, InboundTrack>();
type PlayoutReading = PlayoutPoll & { receivers: Set<RTCRtpReceiver> };
let previousPlayout: { room: typeof state.livekitRoom; reports: Map<string, PlayoutReading> } | null = null;
let previousOutbound: { track: object; sender: RTCRtpSender | undefined; reports: Map<string, RtcStat> } | null = null;
let previousChecks: { seconds: number; checks: number; identity: string; publication: unknown } | null = null;
const inboundLoss = createLossWindow();
const outboundLoss = createLossWindow();

type InboundCounts = Pick<
  StrainCounts,
  'inboundPackets' | 'inboundLost' | 'inboundDiscarded' | 'playedSamples' | 'concealedSamples' | 'jitterMs'
> & {
  /** Each speaker's microphone over the poll, as the server's voice verdict reads it. */
  heard: HeardPoll[];
  /** How long a played sample of the microphones waited in the jitter buffer, on average; null without any. */
  jitterBufferMs: number | null;
  playout: PlayoutPoll | null;
  receiveEngine: 'browser' | 'native';
  nativeHeard?: NativeHeardPoll;
  diagnosticReadings: DiagnosticReadings;
  nativeDiagnostics?: VoiceDiagnosticAudio;
};
type OutboundCounts = Pick<PollCounts, 'outboundPackets' | 'outboundLost' | 'rttSeconds' | 'rttChecks'>;

function readNativeInbound(counts: InboundCounts): [bufferSeconds: number, bufferSamples: number] {
  const deltas = hasOwnerPlayout() ? takeOwnerPlayoutDeltas() : takeNativeVoiceDeltas();
  if (!deltas) return [0, 0];
  const { playedSamples, concealedSamples, gaps, bufferSeconds, bufferSamples } = deltas;
  if (playedSamples > 0) {
    counts.playedSamples += playedSamples;
    counts.concealedSamples += concealedSamples;
    counts.nativeHeard = { playedSamples, concealedSamples, gaps };
  }
  if (deltas.diagnostics) counts.nativeDiagnostics = deltas.diagnostics;
  return [bufferSeconds, bufferSamples];
}

function playoutDelta(readings: Map<string, PlayoutReading>): PlayoutPoll | null {
  const room = state.livekitRoom;
  const before = previousPlayout?.room === room ? previousPlayout?.reports : undefined;
  previousPlayout = { room, reports: readings };
  let result: PlayoutPoll | null = null;
  for (const [id, reading] of readings) {
    const last = before?.get(id);
    if (
      !last ||
      ![...reading.receivers].some((receiver) => last.receivers.has(receiver)) ||
      reading.totalSeconds < last.totalSeconds ||
      reading.synthesizedSeconds < last.synthesizedSeconds ||
      reading.events < last.events
    )
      continue;
    result ??= { totalSeconds: 0, synthesizedSeconds: 0, events: 0 };
    result.totalSeconds += reading.totalSeconds - last.totalSeconds;
    result.synthesizedSeconds += reading.synthesizedSeconds - last.synthesizedSeconds;
    result.events += reading.events - last.events;
  }
  return result;
}

async function updateInboundAudioStats(
  isCurrent: () => boolean,
  native: boolean,
  receivePath: number
): Promise<InboundCounts> {
  const counts: InboundCounts = {
    inboundPackets: 0,
    inboundLost: 0,
    inboundDiscarded: 0,
    playedSamples: 0,
    concealedSamples: 0,
    jitterMs: null,
    heard: [],
    jitterBufferMs: null,
    playout: null,
    receiveEngine: native ? 'native' : 'browser',
    diagnosticReadings: new Map()
  };
  const current = new Map<object, InboundTrack>();
  const playout = new Map<string, PlayoutReading>();
  let jitterSum = 0;
  let jitterCount = 0;
  let bufferSeconds = 0;
  let bufferSamples = 0;
  for (const [peerId, peer] of state.peers) {
    // Screen audio is not the voice the status speaks of.
    let heard: HeardPoll | null = null;
    for (const publication of peer.livekitParticipant?.audioTrackPublications?.values() || []) {
      const voice = isMicrophonePublication(publication);
      const track = publication.track;
      if (!track || publication.isMuted || (voice && native)) continue;
      const receiver = track.receiver;
      const source = receiver ?? track;
      if (current.has(source)) continue;
      const prior = previousInbound.get(source);
      const path = voice ? receivePath : null;
      const beforeTrack =
        prior?.track === track && prior.peerId === peerId && prior.receivePath === path ? prior.reports : undefined;
      const readings = new Map<string, RtcStat>();
      const stats = readRtcStats(await track.getRTCStatsReport?.().catch(() => undefined));
      if (!isCurrent()) return counts;
      if (
        publication.track !== track ||
        track.receiver !== receiver ||
        publication.isMuted ||
        state.peers.get(peerId) !== peer
      )
        continue;
      current.set(source, { peerId, track, receivePath: path, reports: readings });
      for (const report of stats.values()) {
        if (report.type === 'media-playout') {
          const { totalSamplesDuration, synthesizedSamplesDuration, synthesizedSamplesEvents } = report;
          if (
            receiver &&
            totalSamplesDuration !== undefined &&
            synthesizedSamplesDuration !== undefined &&
            synthesizedSamplesEvents !== undefined
          ) {
            // Multiple audio receivers can report the same shared playout object.
            const receivers = playout.get(report.id)?.receivers ?? new Set<RTCRtpReceiver>();
            receivers.add(receiver);
            playout.set(report.id, {
              totalSeconds: totalSamplesDuration,
              synthesizedSeconds: synthesizedSamplesDuration,
              events: synthesizedSamplesEvents,
              receivers
            });
          }
          continue;
        }
        if (report.type !== 'inbound-rtp' || (report.kind ?? report.mediaType) !== 'audio') continue;
        if (voice || isScreenAudioPublication(publication)) {
          observeDiagnosticAudio(counts.diagnosticReadings, track, voice ? 'microphone' : 'screen', report);
        }
        const before = beforeTrack?.get(report.id);
        if (before && sameRtpStream(report, before) && isOldReading(report, before)) {
          readings.set(report.id, before);
          continue;
        }
        readings.set(report.id, report);
        if (report.jitter !== undefined) {
          jitterSum += report.jitter * 1000;
          jitterCount += 1;
        }
        if (!before || !sameRtpStream(report, before)) continue;
        const received = monotonicDelta(report.packetsReceived, before.packetsReceived);
        if (received === undefined && report.packetsReceived !== undefined && before.packetsReceived !== undefined) {
          log.debug('voice RTP interval omitted', {
            reason: 'packets-received-decreased',
            previous: before.packetsReceived,
            current: report.packetsReceived
          });
          continue;
        }
        const lost = received === undefined ? 0 : packetLossDelta(report.packetsLost, before.packetsLost);
        const packets = (received ?? 0) + lost;
        counts.inboundLost += lost;
        counts.inboundPackets += packets;
        counts.inboundDiscarded += monotonicDelta(report.packetsDiscarded, before.packetsDiscarded) ?? 0;
        const played = monotonicDelta(report.totalSamplesReceived, before.totalSamplesReceived);
        const recovery = recoveryDelta(report, before, played, 'browser');
        if (played !== undefined && recovery) {
          counts.playedSamples += played;
          counts.concealedSamples += recovery.concealedSamples;
        }
        if (!voice) continue;
        // The legacy speaker payload requires recovery counts. Skip a broken recovery interval
        // in that payload while retaining its valid network and buffer deltas.
        const recoveryUnknown =
          !recovery && (report.concealedSamples !== undefined || before.concealedSamples !== undefined);
        if (!recoveryUnknown && (packets || recovery?.concealedSamples || recovery?.gaps)) {
          heard ??= { peerId, packets: 0, lost: 0, concealedSamples: 0, gaps: 0 };
          heard.packets += packets;
          heard.lost += lost;
          heard.concealedSamples += recovery?.concealedSamples ?? 0;
          heard.gaps += recovery?.gaps ?? 0;
        }
        const seconds = monotonicDelta(report.jitterBufferDelay, before.jitterBufferDelay);
        const samples = monotonicDelta(report.jitterBufferEmittedCount, before.jitterBufferEmittedCount);
        if (seconds !== undefined && samples) {
          bufferSeconds += seconds;
          bufferSamples += samples;
        }
      }
    }
    if (heard) counts.heard.push(heard);
  }
  previousInbound = current;
  if (native) {
    const [seconds, samples] = readNativeInbound(counts);
    bufferSeconds += seconds;
    bufferSamples += samples;
  }
  counts.jitterBufferMs = bufferSamples > 0 ? Math.round((bufferSeconds / bufferSamples) * 1000) : null;
  counts.playout = playoutDelta(playout);
  state.localNetwork.inboundLossPct = inboundLoss.add(counts.inboundLost, counts.inboundPackets);
  state.localNetwork.jitterMs = jitterCount > 0 ? Math.round(jitterSum / jitterCount) : null;
  counts.jitterMs = state.localNetwork.jitterMs;
  return counts;
}

function sameRtpStream(now: RtcStat, before: RtcStat): boolean {
  return now.type === before.type && now.ssrc === before.ssrc;
}

function isOldReading(now: RtcStat, before: RtcStat): boolean {
  return now.timestamp !== undefined && before.timestamp !== undefined && now.timestamp <= before.timestamp;
}

type VideoCounts = Pick<
  StrainCounts,
  'encodeSeconds' | 'encodeCpuSeconds' | 'framesReceived' | 'framesDropped' | 'videoPackets' | 'videoLost'
>;
interface VideoReading {
  seconds: number;
  cpuSeconds: number;
  received: number;
  dropped: number;
  packets: number;
  lost: number;
}
let previousVideo = new Map<string, VideoReading>();

/**
 * The poll's own video counters for the strain watch (call-strain.ts): how
 * long our encoders ran and how much of it the browser held them back for
 * CPU, each source once (simulcast layers of one camera share its time); and,
 * only while the system is busy, other people's frames that arrived and those
 * dropped, with their packets and the lost ones. No video, no stats read.
 */
async function readVideoStrain(isCurrent: () => boolean): Promise<VideoCounts> {
  const counts: VideoCounts = {
    encodeSeconds: 0,
    encodeCpuSeconds: 0,
    framesReceived: 0,
    framesDropped: 0,
    videoPackets: 0,
    videoLost: 0
  };
  const encodedBySource = new Map<string, { seconds: number; cpuSeconds: number }>();
  // Screen audio comes along with the screen; only video entries of the reports count.
  const tracks: Array<{ getRTCStatsReport?(): Promise<RTCStatsReport | undefined> } | undefined> = [
    state.localCameraPublication,
    ...state.localScreenPublications.values()
  ].map((publication) => publication?.track);
  if (isSystemBusy()) {
    for (const peer of state.peers.values()) {
      const participant = peer.livekitMediaParticipant ?? peer.livekitParticipant;
      for (const publication of participant?.videoTrackPublications?.values() || []) {
        tracks.push(publication.track);
      }
    }
  }
  const current = new Map<string, VideoReading>();
  for (const track of tracks) {
    const stats = readRtcStats(await track?.getRTCStatsReport?.().catch(() => undefined));
    if (!isCurrent()) return counts;
    for (const report of stats.values()) {
      if (report.kind !== 'video' || (report.type !== 'outbound-rtp' && report.type !== 'inbound-rtp')) continue;
      const reading: VideoReading = {
        seconds: report.qualityLimitationSeconds ?? 0,
        cpuSeconds: report.qualityLimitationCpuSeconds ?? 0,
        received: report.type === 'inbound-rtp' ? report.framesReceived || 0 : 0,
        dropped: report.type === 'inbound-rtp' ? report.framesDropped || 0 : 0,
        packets: report.type === 'inbound-rtp' ? report.packetsReceived || 0 : 0,
        lost: report.type === 'inbound-rtp' ? Math.max(0, report.packetsLost || 0) : 0
      };
      current.set(report.id, reading);
      // A stream first seen this poll only sets its baseline: its totals go back to its start.
      const before = previousVideo.get(report.id);
      if (!before) continue;
      if (report.type === 'outbound-rtp') {
        const source = report.mediaSourceId ?? report.id;
        const encoded = encodedBySource.get(source) ?? { seconds: 0, cpuSeconds: 0 };
        encoded.seconds = Math.max(encoded.seconds, counterGrowth(reading.seconds, before.seconds));
        encoded.cpuSeconds = Math.max(encoded.cpuSeconds, counterGrowth(reading.cpuSeconds, before.cpuSeconds));
        encodedBySource.set(source, encoded);
        continue;
      }
      const lost = counterGrowth(reading.lost, before.lost);
      counts.framesReceived += counterGrowth(reading.received, before.received);
      counts.framesDropped += counterGrowth(reading.dropped, before.dropped);
      counts.videoLost += lost;
      counts.videoPackets += lost + counterGrowth(reading.packets, before.packets);
    }
  }
  for (const encoded of encodedBySource.values()) {
    counts.encodeSeconds += encoded.seconds;
    counts.encodeCpuSeconds += Math.min(encoded.cpuSeconds, encoded.seconds);
  }
  previousVideo = current;
  return counts;
}

type PollLoad = LoadCounts & { memory?: DesktopMemory };
const NO_LOAD: LoadCounts = { appCpuMs: 0, systemBusyMs: 0, systemTotalMs: 0 };
let previousLoad: LoadCounts | null = null;

function toLoadReading(value: unknown): LoadCounts | null {
  if (!isRecord(value)) return null;
  const { appCpuMs, systemBusyMs, systemTotalMs } = value;
  if (typeof appCpuMs !== 'number' || typeof systemBusyMs !== 'number' || typeof systemTotalMs !== 'number')
    return null;
  return [appCpuMs, systemBusyMs, systemTotalMs].every((field) => Number.isFinite(field) && field >= 0)
    ? { appCpuMs, systemBusyMs, systemTotalMs }
    : null;
}

/**
 * CPU counters are cumulative and need a baseline. Memory is an instantaneous
 * snapshot, usable even on the first poll or when the CPU reading is invalid.
 */
async function readDesktopLoad(isCurrent: () => boolean): Promise<PollLoad> {
  const bridge = getInstalledCallPorts()?.platform.desktop.load;
  if (typeof bridge?.read !== 'function') return NO_LOAD;
  const raw = await bridge.read().catch(() => null);
  if (!isCurrent() || !isRecord(raw)) return NO_LOAD;
  const memory = parseDesktopMemory(raw.memory);
  const snapshot = memory ? { memory } : {};
  const reading = toLoadReading(raw);
  if (!reading) return { ...NO_LOAD, ...snapshot };
  const before = previousLoad;
  previousLoad = reading;
  if (
    !before ||
    reading.appCpuMs < before.appCpuMs ||
    reading.systemBusyMs < before.systemBusyMs ||
    reading.systemTotalMs < before.systemTotalMs
  ) {
    return { ...NO_LOAD, ...snapshot };
  }
  return {
    ...snapshot,
    appCpuMs: reading.appCpuMs - before.appCpuMs,
    systemBusyMs: reading.systemBusyMs - before.systemBusyMs,
    systemTotalMs: reading.systemTotalMs - before.systemTotalMs
  };
}

const NO_OUTBOUND: OutboundCounts = { outboundPackets: 0, outboundLost: 0, rttSeconds: 0, rttChecks: 0 };

async function updateLocalLiveKitLatency(isCurrent: () => boolean): Promise<OutboundCounts> {
  try {
    const publication = state.localMicPublication || findLocalMicrophonePublication() || findFirstLocalPublication();
    const track = publication?.track;
    const readStarted = performance.now();
    const stats = readRtcStats(await track?.getRTCStatsReport?.());
    if (!isCurrent()) return NO_OUTBOUND;
    lastStatsReadMs = Math.max(0, Math.round(performance.now() - readStarted));
    lastStatsReceivedAt = performance.now();
    lastMicSourceAvailable = [...stats.values()].some(
      (report) => report.type === 'media-source' && report.kind === 'audio'
    );
    lastMicUpstreamPaused = publication?.track ? publication.track.isUpstreamPaused === true : null;
    noteMicSend(readMicSend(stats));
    const rtt = observeRoundTripTime(stats, state.roomId, publication);
    reportedRttMs = rtt.kind === 'fresh' ? Math.round(rtt.valueMs) : null;
    rttUnchanged = rtt.kind === 'unchanged';
    state.localPingMs = lastFreshRtt === null ? null : Math.round(lastFreshRtt.valueMs);
    const outbound = outboundNetwork(stats);
    const packets = noteOutboundPackets(stats, publication?.isMuted ? undefined : track, track?.sender);
    state.localNetwork.outboundLossPct = outboundLoss.add(packets.lost, packets.sent);
    state.localNetwork.transport = outbound.transport;
    const pairId = [...stats.values()].find(isActiveCandidatePair)?.id ?? null;
    const checks = noteChecks(outbound.rttSeconds, outbound.rttChecks, `${state.roomId}:${pairId}`, track);
    return { outboundPackets: packets.sent, outboundLost: packets.lost, ...checks };
  } catch (error) {
    if (!isCurrent()) return NO_OUTBOUND;
    state.localPingMs = null;
    reportedRttMs = null;
    rttUnchanged = false;
    lastFreshRtt = null;
    previousRtt = null;
    lastMicSourceAvailable = false;
    lastMicUpstreamPaused = null;
    lastStatsReceivedAt = null;
    previousOutbound = null;
    previousChecks = null;
    log.warn('liveKit latency unavailable', errorContext(error));
    return NO_OUTBOUND;
  }
}

interface RttObservation {
  identity: string;
  valueMs: number;
  timestamp: number | undefined;
  counter: number | undefined;
}
let previousRtt: (RttObservation & { roomId: string; publication: unknown; observedAt: number }) | null = null;
let lastFreshRtt: { valueMs: number; at: number } | null = null;
let reportedRttMs: number | null = null;
let rttUnchanged = false;
const RTT_LAST_RECEIPT_MS = 9000;

type RttReading = { kind: 'fresh'; valueMs: number } | { kind: 'unchanged' } | { kind: 'invalid' };

/** Only a new measurement is a fresh ping. Counter-less reports have observation-only timestamp confidence. */
export function selectFreshRoundTripTime(
  stats: Map<string, RtcStat>,
  roomId: string,
  publication: unknown,
  now = performance.now()
): number | null {
  const reading = observeRoundTripTime(stats, roomId, publication, now);
  return reading.kind === 'fresh' ? reading.valueMs : null;
}

function observeRoundTripTime(
  stats: Map<string, RtcStat>,
  roomId: string,
  publication: unknown,
  now = performance.now()
): RttReading {
  const candidate = [...stats.values()].find(isActiveCandidatePair);
  const remote = [...stats.values()].find(
    (report) => report.type === 'remote-inbound-rtp' && report.roundTripTime !== undefined
  );
  const value = candidate?.currentRoundTripTime;
  const candidateMeasured =
    value !== undefined &&
    value <= MAX_REPORTED_MS / 1000 &&
    (candidate?.responsesReceived !== undefined ? candidate.responsesReceived > 0 : value > 0);
  const source = candidateMeasured ? candidate : remote;
  const seconds = source === candidate ? value : remote?.roundTripTime;
  if (!source || seconds === undefined || seconds > MAX_REPORTED_MS / 1000) {
    previousRtt = null;
    lastFreshRtt = null;
    return { kind: 'invalid' };
  }
  const observation: RttObservation = {
    identity: `${candidate?.id ?? 'none'}:${source.type}:${source.id}`,
    valueMs: seconds * 1000,
    timestamp: source.timestamp,
    counter: source === candidate ? source.responsesReceived : source.roundTripTimeMeasurements
  };
  const before = previousRtt;
  previousRtt = { ...observation, roomId, publication, observedAt: now };
  if (
    !before ||
    before.roomId !== roomId ||
    before.publication !== publication ||
    before.identity !== observation.identity
  ) {
    lastFreshRtt = null;
    return { kind: 'invalid' };
  }
  if (now < before.observedAt) {
    lastFreshRtt = null;
    return { kind: 'invalid' };
  }
  if (observation.counter !== undefined) {
    if (before.counter === undefined || observation.counter < before.counter) {
      lastFreshRtt = null;
      return { kind: 'invalid' };
    }
    if (observation.counter === before.counter) {
      if (lastFreshRtt && now - lastFreshRtt.at < RTT_LAST_RECEIPT_MS) return { kind: 'unchanged' };
      lastFreshRtt = null;
      return { kind: 'invalid' };
    }
  } else if (
    observation.timestamp === undefined ||
    before.timestamp === undefined ||
    observation.timestamp < before.timestamp
  ) {
    lastFreshRtt = null;
    return { kind: 'invalid' };
  } else if (observation.timestamp === before.timestamp) {
    if (lastFreshRtt && now - lastFreshRtt.at < RTT_LAST_RECEIPT_MS) return { kind: 'unchanged' };
    lastFreshRtt = null;
    return { kind: 'invalid' };
  }
  lastFreshRtt = { valueMs: observation.valueMs, at: now };
  return { kind: 'fresh', valueMs: observation.valueMs };
}

/** Sender and RTCP reports advance independently. A repeated RTCP report must not erase valid sends. */
function noteOutboundPackets(
  stats: Map<string, RtcStat>,
  track: object | undefined,
  sender: RTCRtpSender | undefined
): { lost: number; sent: number } {
  const lastOutbound = previousOutbound;
  const before = lastOutbound?.track === track && lastOutbound?.sender === sender ? lastOutbound?.reports : undefined;
  const current = new Map<string, RtcStat>();
  previousOutbound = track ? { track, sender, reports: current } : null;
  let sent = 0;
  let lost = 0;
  let continuousSender = true;
  let hasSender = false;
  for (const reading of stats.values()) {
    if (reading.type !== 'outbound-rtp' && reading.type !== 'remote-inbound-rtp') continue;
    const kind = reading.kind ?? reading.mediaType;
    if (kind !== undefined && kind !== 'audio') continue;
    const last = before?.get(reading.id);
    const same = last && sameRtpStream(reading, last);
    if (same && isOldReading(reading, last)) {
      current.set(reading.id, last);
      if (reading.type === 'outbound-rtp') hasSender = true;
      continue;
    }
    current.set(reading.id, reading);
    if (reading.type === 'outbound-rtp') {
      hasSender = true;
      const delta = same ? monotonicDelta(reading.packetsSent, last.packetsSent) : undefined;
      if (delta === undefined) continuousSender = false;
      else sent += delta;
    } else if (same) {
      lost += packetLossDelta(reading.packetsLost, last.packetsLost);
    }
  }
  return { sent, lost: hasSender && continuousSender ? lost : 0 };
}

/** The poll's own connection checks; a new pair (an ICE restart) starts a new baseline. */
function noteChecks(
  seconds: number | null,
  checks: number | null,
  identity: string,
  publication: unknown
): Pick<PollCounts, 'rttSeconds' | 'rttChecks'> {
  if (seconds === null || checks === null) return { rttSeconds: 0, rttChecks: 0 };
  const before = previousChecks;
  previousChecks = { seconds, checks, identity, publication };
  if (
    !before ||
    before.identity !== identity ||
    before.publication !== publication ||
    checks <= before.checks ||
    seconds < before.seconds
  )
    return { rttSeconds: 0, rttChecks: 0 };
  return { rttSeconds: seconds - before.seconds, rttChecks: checks - before.checks };
}

interface OutboundNetwork {
  /** Our audio packets the SFU says it never got (remote-inbound-rtp), since the stream began. */
  packetsLost: number | null;
  /** Our audio packets sent (outbound-rtp), since the stream began. */
  packetsSent: number | null;
  /** The selected pair's round trips summed, in seconds, and how many checks, since it began. */
  rttSeconds: number | null;
  rttChecks: number | null;
  transport: 'udp' | 'tcp' | 'relay' | null;
}

/**
 * Upstream loss counters as the SFU reports them back, the connection's
 * round-trip totals, and the transport of the selected candidate pair: a relay
 * or TCP candidate means UDP was blocked and latency/jitter will be worse.
 */
export function getOutboundNetworkFromStats(report: RtcStatsSource | undefined): OutboundNetwork {
  return outboundNetwork(readRtcStats(report));
}

function outboundNetwork(stats: Map<string, RtcStat>): OutboundNetwork {
  let packetsLost: number | null = null;
  let packetsSent: number | null = null;
  let rttSeconds: number | null = null;
  let rttChecks: number | null = null;
  let transport: 'udp' | 'tcp' | 'relay' | null = null;
  for (const report of stats.values()) {
    // Audio only: with no microphone the first publication may be a camera.
    if (report.kind !== undefined && report.kind !== 'audio') continue;
    if (report.type === 'remote-inbound-rtp' && report.packetsLost !== undefined) {
      packetsLost = (packetsLost ?? 0) + Math.max(0, report.packetsLost);
    }
    if (report.type === 'outbound-rtp' && report.packetsSent !== undefined) {
      packetsSent = (packetsSent ?? 0) + report.packetsSent;
    }
    if (isActiveCandidatePair(report)) {
      if (report.totalRoundTripTime !== undefined && report.responsesReceived !== undefined) {
        rttSeconds = report.totalRoundTripTime;
        rttChecks = report.responsesReceived;
      }
      const local = report.localCandidateId === undefined ? undefined : stats.get(report.localCandidateId);
      // Mapped-address discovery can relabel a TURN candidate as prflx without changing its relay transport.
      if (local?.candidateType === 'relay' || ['udp', 'tcp', 'tls'].includes(local?.relayProtocol ?? ''))
        transport = 'relay';
      else if (local) transport = local.protocol?.toLowerCase() === 'tcp' ? 'tcp' : 'udp';
    }
  }
  return { packetsLost, packetsSent, rttSeconds, rttChecks, transport };
}
