import type { RoomSnapshot, NativeVoiceCompanions } from '@voiceroom/shared/contracts/realtime';
import type { NativeVoiceAdmissionBody, NativeVoiceFallbackReason } from '@voiceroom/shared/contracts/admission';
import { isLiveKitOnlyIdentity } from '@voiceroom/shared/validation';
import { mediaOwnerIdentity, mediaPeerId } from '../core/media-owners';
import { skipReceiveCompanion, syncNativeOwner } from './native-voice-owner';
import { state } from '../core/room-runtime.store';
import { nativeReceiveRoute, setNativeReceiveRouteActive } from '../core/native-receive-route';
import {
  getParticipantAudioPreference,
  getParticipantAudioPreferenceKey,
  getStoredMasterVolume
} from '../core/settings';
import { createLogger } from '../diagnostics';
import {
  noteNativeVoiceFailure,
  noteNativeVoiceHandedOff,
  noteNativeVoiceStarted,
  resetNativeVoiceTelemetry,
  safeNativeVoiceCode
} from '../core/native-voice-telemetry';
import type { NativeVoiceBridge, NativeVoiceEvent, NativeVoiceStats } from '../desktop-capabilities';
import { getInstalledCallPorts } from '../ports';
import { detachMeter } from '../media/meters';
import { removeAudioElements, setParticipantSpeaking } from '../room/participants';
import { isMicrophonePublication } from './livekit/publication-kinds';
import { syncLiveKitVoiceSubscriptions } from './livekit/remote-participants';
import { setBrowserVoiceHandoffMuted } from './audio-bus';
import { RecoveryHold } from '../media/native-playout-watch';
import { emptyVoiceDeltas, accumulateVoiceDeltas, type VoiceDeltas } from '../media/native-playout-stats';
import type { CallTransport } from '../transport';
import type { RoomOutage } from '../recovery/room-recovery';

const log = createLogger('room:native-receive');
const TRANSPORT_TIMEOUT_MS = 3001;
// A helper that is reconnecting hears nothing. This is long enough for the SDK to
// resume or rejoin, and it is measured from the last time media arrived.
const RECONNECT_TIMEOUT_MS = 8_000;
// The shell allows its helper 4 s to shake hands and 12 s to join. Chromium stays
// audible meanwhile, so wait for the shell's own answer and only then give up.
const START_TIMEOUT_MS = 17_000;
// Start failures that mean the helper never reached the media server.
const NETWORK_JOIN_CODES: ReadonlySet<unknown> = new Set(['join-failed', 'join-timeout']);
const NETWORK_REASONS: ReadonlySet<NativeVoiceFallbackReason> = new Set([
  'admission_unreachable',
  'handoff_disconnected',
  'renewal_unreachable',
  'transport_disconnected'
]);
const STATS_TIMEOUT_MS = 4001;
const COMMAND_TIMEOUT_MS = 10_000;
const OUTPUT_LOSS_GRACE_MS = 1_000;
const STOP_TIMEOUT_MS = 1_000;
const HANDOFF_TIMEOUT_MS = 1_100;
// The first 1 Hz stats sample after output recovery establishes a fresh baseline.
const RESTORED_OUTPUT_CONFIRM_MS = HANDOFF_TIMEOUT_MS + 1_000;
const RENEWAL_MS = 20_000;
const RENEWAL_RETRY_MS = 2_000;
const MAX_READMISSIONS = 3;
// A lost network stops packets before anything reports it, so the playout window
// often wins. Such a stall counts as the network's if an outage shows around it:
// shortly before, or within the app socket's worst case for noticing (a 15 s ping
// with a 30 s timeout, checked every 15 s).
const STALL_OUTAGE_BEFORE_MS = 10_000;
const STALL_OUTAGE_AFTER_MS = 60_000;
// Detection, then the socket's reconnect backoff and connect timeout.
const STALL_RECOVERY_MS = 120_000;
const MAX_TRACK_GAINS = 128;

type Capability = NonNullable<RoomSnapshot['nativeVoice']>;
type Gains = { volumes: Record<string, number>; masterVolume: number };
type Settings = Gains & { tracks: string[]; outputDeviceId: string; customVolume: boolean };
type AppliedSettings = Partial<Gains> & { tracks: string[]; outputDeviceId: string | null };
type Timer = ReturnType<typeof setTimeout>;
type TimerKey = 'statsTimer' | 'transportTimer' | 'expiryTimer';

interface ReceiveSession {
  callId: string;
  bridge: NativeVoiceBridge;
  generation: string;
  settings: Settings;
  supportsProtocol12?: boolean;
  applied?: AppliedSettings;
  selection?: { id: string; resolved: Promise<string | null | undefined> };
  mappedOutput?: { browserId: string; endpointId: string };
  unavailableOutputId?: string;
  unsubscribe?: () => void;
  startSent: boolean;
  started: boolean;
  connected: boolean;
  transport?: 'reconnecting' | 'disconnected';
  outageSince?: number;
  ready: boolean;
  progressed: boolean;
  phase: 'probe' | 'unmuting' | 'confirming' | 'active';
  requestedMute: boolean;
  unmutePending: boolean;
  updating: boolean;
  dirty: boolean;
  stats?: NativeVoiceStats;
  qualityStats?: NativeVoiceStats;
  recovery: RecoveryHold;
  deltas: VoiceDeltas;
  outputMissing?: boolean;
  outputLossTimer?: Timer;
  confirmationTimer?: Timer;
  statsTimer?: Timer;
  transportTimer?: Timer;
  expiryTimer?: Timer;
  renewTimer?: Timer;
  renewal?: AbortController;
}

let capability: Capability | undefined;
let companions: ReadonlyMap<string, string> = new Map();
let session: ReceiveSession | undefined;
let restoring: ReceiveSession | undefined;
let fallbackReason: NativeVoiceFallbackReason | 'unavailable' | undefined;
let readmissions = 0;
let readmissible = false;
let stalledAt: number | undefined;
let lastOutage: RoomOutage | undefined;
let reconnectRequested = false;
let mediaReplacementPending = false;

export { nativeVoiceTelemetryForReport } from '../core/native-voice-telemetry';
export function isNativeVoiceReceiving(): boolean {
  return nativeReceiveRoute.active;
}

export function takeNativeVoiceDeltas(): VoiceDeltas | undefined {
  if (session?.phase !== 'active') return undefined;
  const deltas = session.deltas;
  session.deltas = emptyVoiceDeltas();
  return deltas;
}

export function setNativeVoiceCompanions(mapping: NativeVoiceCompanions | undefined): void {
  companions = new Map(mapping?.companions.map(({ identity, peerId }) => [identity, peerId]));
}

export function syncNativeVoiceSpeakers(
  speakers: readonly { identity: string }[] = state.livekitRoom?.activeSpeakers ?? []
): void {
  const activeIds = new Set(speakers.map(({ identity }) => companions.get(identity) ?? mediaPeerId(identity)));
  const muted = outputMuted();
  for (const peer of state.peers.values()) {
    if (peer.isLocal || peer.id === state.peerId) continue;
    setParticipantSpeaking(peer, !peer.muted && !muted && activeIds.has(peer.id));
  }
}

function outputMuted(): boolean {
  return state.outputMuted || state.localAppAudioSuppressed;
}

export function setNativeVoiceCapability(next: Capability | undefined): void {
  capability = next;
  if (session && next?.stage !== 'receive') {
    fallback(session, 'admission_revoked');
    return;
  }
  if (session && next?.generation !== session.generation) {
    stopReceive(session);
    return;
  }
  syncNativeVoiceReceive();
}

export function revokeNativeVoiceCapability(generation: string): void {
  if (capability?.generation !== generation) return;
  setNativeVoiceCapability({ ...capability, stage: 'off' });
}

function readSettings(): Settings {
  const masterVolume = getStoredMasterVolume() / 100;
  let customVolume = masterVolume !== 1;
  const tracks: string[] = [];
  const volumes: Record<string, number> = {};
  for (const [id, peer] of state.peers) {
    if (!id || peer.isLocal || id === state.peerId || isLiveKitOnlyIdentity(id)) continue;
    const { muted, volume } = getParticipantAudioPreference(getParticipantAudioPreferenceKey(peer.accountUserId, id));
    customVolume ||= volume !== 1;
    if (muted || (state.serverPeerSyncReady && !state.serverPeerIds.has(id))) continue;
    const participant = state.livekitRoom?.remoteParticipants.get(mediaOwnerIdentity(id));
    if (!participant || participant !== peer.livekitParticipant) continue;
    for (const publication of participant.trackPublications.values()) {
      if (isMicrophonePublication(publication) && !publication.isMuted) {
        const sid = publication.trackSid;
        tracks.push(sid);
        if (volume !== 1) volumes[sid] = volume;
      }
    }
  }
  return {
    tracks: tracks.sort(),
    outputDeviceId: state.outputDeviceId,
    volumes,
    masterVolume,
    customVolume
  };
}

export function syncNativeVoiceReceive({ devicesChanged = false } = {}): void {
  syncNativeOwner();
  if (
    skipReceiveCompanion() ||
    fallbackReason ||
    restoring ||
    mediaReplacementPending ||
    !state.joined ||
    !state.livekitRoom ||
    capability?.stage !== 'receive'
  )
    return;
  // The desktop helper cannot decrypt an E2EE call yet; the browser path plays it, encrypted as well.
  if (state.callId) return;
  const ports = getInstalledCallPorts();
  if (ports?.platform.desktop.nativeVoicePreference === 'off') {
    if (session) fallback(session, 'preference_disabled');
    return;
  }
  if (session) {
    syncOutputMute(session);
    if (fallbackReason) return;
  }
  const bridge = ports?.platform.desktop.nativeVoice;
  const admit = ports?.transport.requestNativeVoiceAdmission;
  // Only the eligible main-room owner receives the personal capability. Also
  // require the signed-in renderer and the desktop preload.
  if (!bridge || !admit || ports.identity.current().kind !== 'account') return;
  const settings = readSettings();
  if (session) {
    const current = session;
    if (current.supportsProtocol12 === false && settings.customVolume) {
      fallback(current, 'unsupported_volume');
      return;
    }
    const wasEmpty = current.settings.tracks.length === 0;
    current.settings = settings;
    if (devicesChanged) delete current.selection;
    if (current.startSent && wasEmpty !== (settings.tracks.length === 0)) resetStatsTimer(current);
    if (current.applied) void reconcile(current);
    return;
  }
  const current: ReceiveSession = {
    callId: globalThis.crypto.randomUUID(),
    bridge,
    generation: capability.generation,
    settings,
    startSent: false,
    started: false,
    connected: false,
    ready: false,
    progressed: false,
    phase: 'probe',
    requestedMute: true,
    unmutePending: false,
    updating: false,
    dirty: false,
    deltas: emptyVoiceDeltas(),
    recovery: new RecoveryHold()
  };
  session = current;
  nativeReceiveRoute.settingsChanged = syncNativeVoiceReceive;
  const { roomId, peerId, sessionToken } = state;
  const member = { version: 1, generation: current.generation, roomId, peerId, sessionToken } as const;
  void startReceive(current, member, admit, ports.transport);
}

async function within<T>(operation: () => Promise<T>, ms = COMMAND_TIMEOUT_MS): Promise<T> {
  let timer: Timer | undefined;
  try {
    return await Promise.race([
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Native voice command timed out')), ms);
      }),
      operation()
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function mapOutput(current: ReceiveSession, id: string): Promise<string | null | undefined> {
  if (!id || id === 'default') return null;
  const known = current.mappedOutput?.browserId === id ? current.mappedOutput.endpointId : undefined;
  const result = await within(() =>
    Promise.all([navigator.mediaDevices?.enumerateDevices() ?? [], current.bridge.listOutputs()])
  ).catch(() => undefined);
  if (!result) return known;
  const [devices, outputs] = result;
  const device = devices.find((device) => device.kind === 'audiooutput' && device.deviceId === id);
  const label = device?.label.trim().toLowerCase();
  const matches = label ? outputs.filter((output) => output.name.trim().toLowerCase() === label) : [];
  if (matches.length === 1) return matches[0]?.id;
  if (current.supportsProtocol12) {
    // Keep the native request for a known endpoint so the helper can restore it after unplug.
    if (known) return known;
    if (!device || (label && matches.length === 0)) return null;
  }
  return undefined;
}

async function selectedSettings(current: ReceiveSession): Promise<AppliedSettings | undefined> {
  while (session === current) {
    if (!current.supportsProtocol12 && current.settings.customVolume) {
      fallback(current, 'unsupported_volume');
      return undefined;
    }
    const id = current.settings.outputDeviceId;
    const selection =
      current.selection?.id === id ? current.selection : (current.selection = { id, resolved: mapOutput(current, id) });
    const outputDeviceId = await selection.resolved;
    if (session !== current) return undefined;
    if (current.selection !== selection || current.settings.outputDeviceId !== id) continue;
    if (outputDeviceId !== undefined) {
      if (outputDeviceId !== null && current.supportsProtocol12) {
        current.mappedOutput = { browserId: id, endpointId: outputDeviceId };
      }
      const { tracks, volumes, masterVolume } = current.settings;
      if (current.supportsProtocol12 && Object.keys(volumes).length > MAX_TRACK_GAINS) {
        fallback(current, 'track_volume_limit');
        return undefined;
      }
      return { tracks, outputDeviceId, ...(current.supportsProtocol12 && { volumes, masterVolume }) };
    }
    fallback(current, 'unsupported_output');
  }
  return undefined;
}

async function startReceive(
  current: ReceiveSession,
  member: NativeVoiceAdmissionBody,
  admit: NonNullable<CallTransport['requestNativeVoiceAdmission']>,
  transport: CallTransport
): Promise<void> {
  const { bridge, callId } = current;
  try {
    const status = await within(() => bridge.getCapability());
    if (session !== current) return;
    if (!status.available || status.protocol.major !== 1) {
      // Unavailable and older shells use the same path as a missing preload.
      dispose(current);
      fallbackReason = 'unavailable';
      return;
    }
    current.supportsProtocol12 = status.protocol.minor >= 2;
    if (!(await selectedSettings(current))) return;
  } catch {
    fallback(current, 'capability_failed');
    return;
  }
  const admission = await within(() => admit(member)).catch((error: unknown) => {
    const code = refusalCode(transport, error);
    fallback(current, code ? 'admission_refused' : 'admission_unreachable', code);
    return null;
  });
  if (session !== current) return;
  if (!admission || admission.generation !== current.generation) {
    fallback(current, 'admission_refused');
    return;
  }
  if (admission.expiresAt <= Date.now()) {
    fallback(current, 'admission_expired');
    return;
  }
  const { renewNativeVoiceLease: renew } = transport;
  if (admission.leaseId && renew) {
    startRenewals(current, member, admission.leaseId, admission.expiresAt, renew, transport);
  } else {
    armTimer(current, 'expiryTimer', admission.expiresAt - Date.now(), 'admission_expired');
  }
  const settings = await selectedSettings(current);
  if (!settings || session !== current) return;
  try {
    current.unsubscribe = bridge.onEvent((event) => onEvent(current, event));
    // Probe while Chromium plays. Receiving and decoding continue with the
    // helper's render gain at zero, so there is only one audible route.
    current.startSent = true;
    const result = await within(
      () =>
        bridge
          .start({ ...settings, muted: true, callId, url: admission.url, token: admission.token })
          .then((response) => {
            if (session !== current) void stop(current);
            return response;
          }),
      START_TIMEOUT_MS
    );
    if (session !== current) return;
    if (!result.ok) {
      fallback(current, 'start_refused', result.code);
      return;
    }
    noteNativeVoiceStarted();
    // Playout can only stall once there is a helper that was told to play.
    current.started = true;
    resetStatsTimer(current);
    current.applied = settings;
    await reconcile(current);
  } catch {
    fallback(current, 'start_failed');
  }
}

function refusalCode(transport: CallTransport, error: unknown): string | undefined {
  const failure = transport.failure(error);
  return failure && failure.status >= 400 && failure.code ? failure.code : undefined;
}

function startRenewals(
  current: ReceiveSession,
  member: NativeVoiceAdmissionBody,
  leaseId: string,
  expiresAt: number,
  renew: NonNullable<CallTransport['renewNativeVoiceLease']>,
  transport: CallTransport
): void {
  let deadline = expiresAt;
  let retryMs = RENEWAL_RETRY_MS;
  function schedule(delay: number): void {
    if (Date.now() + delay >= deadline) return;
    current.renewTimer = setTimeout(() => void renewLease(), delay);
  }

  function armExpiry(): void {
    armTimer(current, 'expiryTimer', deadline - Date.now(), 'renewal_unreachable');
  }

  async function renewLease(): Promise<void> {
    if (session !== current || Date.now() >= deadline) return;
    const controller = new AbortController();
    current.renewal = controller;
    try {
      const renewal = await renew({ ...member, leaseId }, controller.signal);
      if (session !== current || Date.now() >= deadline) return;
      if (renewal.leaseId !== leaseId || renewal.expiresAt <= deadline) {
        fallback(current, 'admission_refused');
        return;
      }
      deadline = renewal.expiresAt;
      retryMs = RENEWAL_RETRY_MS;
      armExpiry();
      schedule(RENEWAL_MS);
    } catch (error) {
      if (session !== current || controller.signal.aborted || Date.now() >= deadline) return;
      const code = refusalCode(transport, error);
      if (code) {
        fallback(current, 'admission_refused', code);
        return;
      }
      schedule(retryMs);
      retryMs *= 2;
    } finally {
      delete current.renewal;
    }
  }
  armExpiry();
  schedule(RENEWAL_MS);
}

async function reconcile(current: ReceiveSession): Promise<void> {
  current.dirty = true;
  if (current.updating) return;
  current.updating = true;
  try {
    while (session === current && current.dirty && current.applied) {
      current.dirty = false;
      const settings = await selectedSettings(current);
      if (!settings || session !== current) return;

      const before = current.applied;
      const tracksChanged = !sameTracks(settings.tracks, before.tracks);
      const outputChanged = settings.outputDeviceId !== before.outputDeviceId;
      const { volumes, masterVolume } = settings;
      const volumesChanged = volumes !== undefined && !sameVolumes(volumes, before.volumes);
      const masterChanged = masterVolume !== undefined && masterVolume !== before.masterVolume;
      if (!tracksChanged && !outputChanged && !volumesChanged && !masterChanged) {
        if (
          !current.dirty &&
          current.phase === 'probe' &&
          current.connected &&
          current.ready &&
          current.progressed &&
          !current.outputMissing &&
          settings.tracks.length > 0 &&
          !outputMuted()
        ) {
          await beginHandoff(current);
        }
        continue;
      }

      const result = await within(() =>
        current.bridge.update({
          callId: current.callId,
          ...(tracksChanged && { tracks: settings.tracks }),
          ...(outputChanged && { outputDeviceId: settings.outputDeviceId }),
          ...(volumesChanged && { volumes }),
          ...(masterChanged && { masterVolume })
        })
      );
      if (session !== current) return;
      if (!result.ok) {
        fallback(current, 'update_refused');
        return;
      }
      if (tracksChanged && current.phase === 'probe') {
        delete current.stats;
        current.progressed = false;
      }
      if (tracksChanged && current.phase === 'active') {
        delete current.qualityStats;
        current.deltas = emptyVoiceDeltas();
      }
      current.applied = settings;
    }
  } catch {
    fallback(current, 'update_failed');
  } finally {
    current.updating = false;
  }
}

function syncOutputLossTimer(current: ReceiveSession): void {
  if (!current.outputMissing || outputMuted()) {
    clearTimeout(current.outputLossTimer);
    delete current.outputLossTimer;
    return;
  }
  current.outputLossTimer ??= setTimeout(
    () => fallback(current, 'unsupported_output', 'output-not-rendering'),
    OUTPUT_LOSS_GRACE_MS
  );
}

function syncOutputMute(current: ReceiveSession): void {
  syncOutputLossTimer(current);
  const muted = outputMuted();
  if (muted === current.requestedMute) return;
  if (muted && current.unmutePending) {
    // Fence a late unmute acknowledgment with stop. Send mute immediately,
    // even if the helper is still processing the preceding command.
    void updateMute(current, true);
    fallback(current, 'deafened_during_unmute');
    return;
  }
  if (current.phase !== 'confirming' && current.phase !== 'active') return;
  void updateMute(current, muted);
  if (current.phase === 'active') syncNativeVoiceSpeakers();
}

async function updateMute(current: ReceiveSession, muted: boolean): Promise<boolean> {
  current.requestedMute = muted;
  if (!muted) current.unmutePending = true;
  try {
    const result = await within(() => current.bridge.update({ callId: current.callId, muted }), HANDOFF_TIMEOUT_MS);
    if (session !== current) return false;
    if (result.ok) return true;
    fallback(current, muted ? 'mute_refused' : 'unmute_refused');
  } catch {
    fallback(current, muted ? 'mute_failed' : 'unmute_failed');
  } finally {
    if (!muted) current.unmutePending = false;
  }
  return false;
}

async function beginHandoff(current: ReceiveSession): Promise<void> {
  current.phase = 'unmuting';
  if (!(await updateMute(current, false)) || session !== current) return;
  current.phase = 'confirming';
  syncOutputMute(current);
  if (session !== current) return;
  confirmOutput(current, HANDOFF_TIMEOUT_MS);
}

function confirmOutput(current: ReceiveSession, duration: number): void {
  clearTimeout(current.confirmationTimer);
  current.progressed = false;
  setBrowserVoiceHandoffMuted(!current.outputMissing);
  if (!current.outputMissing) current.confirmationTimer = setTimeout(() => finishHandoff(current), duration);
}

function finishHandoff(current: ReceiveSession): void {
  if (!current.progressed) {
    fallback(current, 'handoff_stalled');
    return;
  }
  current.phase = 'active';
  try {
    suspendBrowserVoice();
    noteNativeVoiceHandedOff();
  } catch {
    fallback(current, 'handoff_failed');
  } finally {
    setBrowserVoiceHandoffMuted(false);
  }
}

function sameTracks(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((sid, i) => sid === b[i]);
}

function sameVolumes(next: Record<string, number>, previous: Record<string, number> = {}): boolean {
  const entries = Object.entries(next);
  return entries.length === Object.keys(previous).length && entries.every(([sid, gain]) => gain === previous[sid]);
}

function onEvent(current: ReceiveSession, event: NativeVoiceEvent): void {
  if (session !== current || event.callId !== current.callId) return;
  switch (event.kind) {
    case 'owner-media':
    case 'private-status':
      return;
    case 'media-ready':
      if (!current.connected) break;
      current.ready = true;
      void reconcile(current);
      break;
    case 'stats': {
      const before = current.stats;
      if (current.phase === 'active' && current.connected) {
        const baseline = current.qualityStats;
        if (!baseline || event.at > baseline.at) {
          if (baseline) accumulateVoiceDeltas(current.deltas, event, baseline);
          current.qualityStats = event;
        }
      }
      if (!current.connected && current.phase !== 'active') break;
      current.stats = event;
      const received = (event.totalSamplesReceived ?? 0) > (before?.totalSamplesReceived ?? 0);
      const emitted = event.jitterBufferEmittedCount > (before?.jitterBufferEmittedCount ?? 0);
      const grew = before !== undefined && (received || emitted);
      if (current.phase === 'confirming') current.progressed = grew;
      // The helper is subscribing again, so missing samples are not yet a stall.
      if (current.recovery.holds(event) && !grew) resetStatsTimer(current);
      if (grew) {
        current.progressed = true;
        if (!current.transport) delete current.outageSince;
        resetStatsTimer(current);
        if (current.phase === 'probe') void reconcile(current);
      }
      break;
    }
    case 'transport': {
      current.connected = event.state === 'connected';
      if (!current.connected) {
        delete current.qualityStats;
        current.deltas = emptyVoiceDeltas();
      }
      if (current.phase !== 'active') {
        delete current.stats;
        current.progressed = false;
        if (!current.connected) {
          current.ready = false;
          if (current.phase !== 'probe') {
            fallback(current, 'handoff_disconnected');
            break;
          }
        }
      }
      watchTransport(current, event.state);
      break;
    }
    case 'fault':
      fallback(current, 'helper_fault', event.code);
      break;
    case 'stopped':
      fallback(current, 'helper_stopped');
      break;
    case 'device':
      if (current.supportsProtocol12) {
        const wasMissing = current.outputMissing;
        current.outputMissing = event.effectiveOutputDeviceId === null;
        syncOutputLossTimer(current);
        if (current.phase === 'confirming' && Boolean(wasMissing) !== current.outputMissing) {
          delete current.stats;
          confirmOutput(current, RESTORED_OUTPUT_CONFIRM_MS);
        }
        if (current.outputMissing) break;
        if (wasMissing && current.phase === 'probe') void reconcile(current);
      }
      if (
        current.supportsProtocol12 &&
        event.fallback === 'selected-output-unavailable' &&
        event.outputDeviceId !== null
      ) {
        if (current.unavailableOutputId !== event.outputDeviceId) {
          current.unavailableOutputId = event.outputDeviceId;
          log.info('native receive using default output', { reason: event.fallback });
        }
      } else if (event.outputDeviceId !== null && event.outputDeviceId !== event.effectiveOutputDeviceId) {
        fallback(current, 'unsupported_output');
      } else {
        delete current.unavailableOutputId;
      }
      break;
  }
}

function armTimer(current: ReceiveSession, key: TimerKey, ms: number, reason: NativeVoiceFallbackReason): void {
  clearTimeout(current[key]);
  current[key] = setTimeout(() => fallback(current, reason), ms);
}

/** While the helper is not connected, its reconnect deadline stands in for the playout one. */
function watchTransport(current: ReceiveSession, next: 'connected' | 'reconnecting' | 'disconnected'): void {
  const previous = current.transport;
  if (next === 'connected') {
    if (!previous) return;
    delete current.transport;
    clearTimeout(current.transportTimer);
    // With nothing to hear there is no media to prove the recovery by.
    if (!current.settings.tracks.length) delete current.outageSince;
    resetStatsTimer(current);
    return;
  }
  // A repeated state must not restart its own deadline.
  if (next === previous) return;
  current.transport = next;
  clearTimeout(current.statsTimer);
  current.outageSince ??= performance.now();
  const left = Math.max(0, current.outageSince + RECONNECT_TIMEOUT_MS - performance.now());
  armTimer(
    current,
    'transportTimer',
    next === 'disconnected' ? Math.min(left, TRANSPORT_TIMEOUT_MS) : left,
    'transport_disconnected'
  );
}

function resetStatsTimer(current: ReceiveSession): void {
  clearTimeout(current.statsTimer);
  if (current.started && !current.transport && current.settings.tracks.length > 0) {
    armTimer(current, 'statsTimer', STATS_TIMEOUT_MS, 'stats_stalled');
  }
}

function suspendBrowserVoice(): void {
  setNativeReceiveRouteActive(true);
  for (const peer of state.peers.values()) {
    if (peer.isLocal || peer.id === state.peerId) continue;
    removeAudioElements(peer);
    peer.stream = null;
    peer.micReceiver = null;
    detachMeter(peer);
  }
  syncLiveKitVoiceSubscriptions();
  syncNativeVoiceSpeakers();
}

function noteFallback(reason: NativeVoiceFallbackReason, code?: string): void {
  fallbackReason = reason;
  readmissible = NETWORK_REASONS.has(reason) || NETWORK_JOIN_CODES.has(code);
  stalledAt = reason === 'stats_stalled' ? Date.now() : undefined;
  noteNativeVoiceFailure(reason, code);
  const safe = safeNativeVoiceCode(code);
  log.warn('native receive fallback', { reason, ...(safe && { code: safe }) });
}

function dispose(current: ReceiveSession): void {
  session = undefined;
  delete nativeReceiveRoute.settingsChanged;
  clearTimeout(current.outputLossTimer);
  clearTimeout(current.statsTimer);
  clearTimeout(current.transportTimer);
  clearTimeout(current.expiryTimer);
  clearTimeout(current.renewTimer);
  current.renewal?.abort();
  clearTimeout(current.confirmationTimer);
  current.unsubscribe?.();
}

async function stop(current: ReceiveSession, reason?: NativeVoiceFallbackReason): Promise<void> {
  if (current.startSent) {
    await within(
      () =>
        reason && current.bridge.stopWithReason
          ? current.bridge.stopWithReason({ callId: current.callId, reason })
          : current.bridge.stop({ callId: current.callId }),
      STOP_TIMEOUT_MS
    ).catch(() => {
      log.warn('native receive stop did not complete');
    });
  }
}

function fallback(current: ReceiveSession, reason: NativeVoiceFallbackReason, code?: string): void {
  if (session !== current) return;
  noteFallback(reason, code);
  stopReceive(current, reason);
}

function stopReceive(current: ReceiveSession, reason?: NativeVoiceFallbackReason): void {
  dispose(current);
  if (current.phase === 'confirming') setBrowserVoiceHandoffMuted(false);
  restoring = current;
  void stop(current, reason).then(() => {
    if (restoring !== current) return;
    restoring = undefined;
    if (current.phase === 'active') {
      setNativeReceiveRouteActive(false);
      for (const peer of state.peers.values()) setParticipantSpeaking(peer, false);
      syncLiveKitVoiceSubscriptions();
    }
    if (reconnectRequested) resumeNativeVoiceAfterReconnect();
  });
}

export function suspendNativeVoiceForMediaChange(): void {
  mediaReplacementPending = true;
  if (session) stopReceive(session);
}

export function markNativeVoiceMediaReplaced(): void {
  mediaReplacementPending = false;
}

function stalledInOutage(): boolean {
  return (
    stalledAt !== undefined &&
    lastOutage !== undefined &&
    Date.now() - stalledAt <= STALL_RECOVERY_MS &&
    lastOutage.from <= stalledAt + STALL_OUTAGE_AFTER_MS &&
    lastOutage.to >= stalledAt - STALL_OUTAGE_BEFORE_MS
  );
}

export function resumeNativeVoiceAfterReconnect(outage?: RoomOutage): void {
  // Kept even if this call cannot act yet: the helper may still be stopping.
  if (outage) lastOutage = outage;
  const ports = getInstalledCallPorts();
  if (!state.joined || state.voiceConnection !== 'connected' || !ports?.transport.realtime.isConnected()) return;
  reconnectRequested = Boolean(restoring);
  if (restoring || mediaReplacementPending) return;
  if (fallbackReason) {
    if (
      !(readmissible || stalledInOutage()) ||
      readmissions >= MAX_READMISSIONS ||
      capability?.stage !== 'receive' ||
      ports.platform.desktop.nativeVoicePreference === 'off'
    )
      return;
    readmissions += 1;
    fallbackReason = undefined;
  }
  syncNativeVoiceReceive();
}

export function resetNativeVoiceReceive(): void {
  capability = undefined;
  setNativeVoiceCompanions(undefined);
  fallbackReason = undefined;
  readmissions = 0;
  stalledAt = undefined;
  lastOutage = undefined;
  reconnectRequested = false;
  mediaReplacementPending = false;
  resetNativeVoiceTelemetry();
  restoring = undefined;
  setNativeReceiveRouteActive(false);
  setBrowserVoiceHandoffMuted(false);
  const current = session;
  if (!current) return;
  dispose(current);
  void stop(current);
}
