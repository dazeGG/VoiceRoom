import {
  hasNativePrivateCall,
  syncNativePrivateCall,
  resetNativePrivateCall,
  requirePrivateBrowserMedia
} from './native-private-call';
import type { NativeVoiceOwnerStatusRequest, NativeVoiceFailureReason } from '@voiceroom/shared/contracts/admission';
import type { Room } from 'livekit-client';
import type { NativeOwnerMedia, OwnerMediaSource } from './native-owner-media';
import { NativeOwnerRawVideo, supportsRawVideoCapture } from './native-owner-raw-video';
import { beginOwnerBrowserPlayout } from './audio-bus';
import type { RoomSnapshot } from '@voiceroom/shared/contracts/realtime';
import { nativeVoiceOwnerIdentity } from '@voiceroom/shared/validation';
import {
  pendingNativeCaptureCutoff,
  recordNativeCaptureCutoff,
  releaseNativeCapture,
  reserveNativeCapture
} from '../core/native-capture-cutoff';
import { useRoomDeviceUiStore } from '../core/room-device-ui.store';
import { listPhysicalDevices } from '@voiceroom/ui/device-list';
import { watch } from 'vue';
import { GATE_THRESHOLD_MIN_DB, type NoiseMode } from '../core/config';
import { hasMicrophoneCaptureIntent } from '../core/microphone-mute';
import { mediaPeerId, mediaOwnerIdentity } from '../core/media-owners';
import { nativeReceiveRoute } from '../core/native-receive-route';
import { state } from '../core/room-runtime.store';
import {
  amplitudeToDb,
  dbToAmplitude,
  getParticipantAudioPreference,
  getParticipantAudioPreferenceKey,
  getStoredMasterVolume,
  getStoredNotificationVolume,
  resolveNoiseMode
} from '../core/settings';
import type {
  NativeVoiceBridge,
  NativeOwnerCommands,
  NativeRawVideoProfile,
  OwnerMediaSnapshot
} from '../desktop-capabilities';
import { getInstalledCallPorts } from '../ports';
import {
  noteNativeVoiceFailure,
  noteNativeVoiceHandedOff,
  noteNativeVoiceStarted,
  safeNativeVoiceCode
} from '../core/native-voice-telemetry';
import { createLogger } from '../diagnostics';
import { setParticipantSpeaking } from '../room/participants';
import { ExclusivePlayoutWatch } from '../media/native-playout-watch';
import { beginOwnerPlayout, observeOwnerPlayout, endOwnerPlayout } from '../media/native-playout-stats';
import type { CallTransport, RunNativeHandoff } from '../transport';

// Longer than the shell's own command timeout: a close still unanswered by then is not coming.
const CLOSE_CONFIRM_MS = 3000;

/** Rejects a reply that does not arrive in time, so that it cannot be waited on for ever. */
function confirmWithin<T>(reply: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const late = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(Error('Microphone close unconfirmed')), ms);
  });
  return Promise.race([reply, late]).finally(() => clearTimeout(timer));
}

export type OwnerHandoffReason = 'profile' | 'media' | 'connection';
const log = createLogger('room:native-owner');
type Failure = { reason: NativeVoiceFailureReason; code?: unknown };
type Capability = RoomSnapshot['nativeVoice'];
type Bridge = NativeVoiceBridge & NativeOwnerCommands;
type Api = NonNullable<CallTransport['nativeOwner']>;
type Candidate = {
  bridge: Bridge;
  api: Api;
  apm: boolean;
  mixed: boolean;
  rawVideo?: boolean;
  maxGain: number;
  modes: readonly NoiseMode[] | undefined;
};

function hasOwnerCommands(bridge: NativeVoiceBridge | undefined): bridge is Bridge {
  return !!(
    bridge?.startOwner &&
    bridge.setOwnerProcessing &&
    bridge.listOwnerInputs &&
    bridge.armOwner &&
    bridge.renewOwner &&
    bridge.setOwnerMic &&
    bridge.readOwnerMedia
  );
}

export function probeNativeOwner(): Promise<Candidate | undefined> | undefined {
  const ports = getInstalledCallPorts();
  const desktop = ports?.platform.desktop;
  const bridge = desktop?.nativeVoice;
  const api = ports?.transport.nativeOwner;
  if (
    state.callId ||
    ports?.identity.current().kind !== 'account' ||
    desktop?.nativeVoicePreference !== 'on' ||
    !api ||
    !hasOwnerCommands(bridge)
  )
    return;
  let timer: ReturnType<typeof setTimeout>;
  const timeout = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => resolve(undefined), 750);
  });
  return Promise.race([
    timeout,
    bridge
      .getCapability()
      .then((cap) =>
        cap.available && cap.ownerVersion === 2
          ? {
              bridge,
              api,
              apm: cap.ownerAudio?.profile === 'webrtc-apm',
              rawVideo:
                cap.rawVideoVersion === 1 && !!bridge.ownerRawVideo && !!api.rawVideo && supportsRawVideoCapture(),
              mixed:
                !!api.media &&
                !!bridge.pushOwnerPlayout &&
                cap.ownerAudio?.profile === 'webrtc-apm' &&
                cap.ownerAudio.browserPlayoutVersion === 1,
              maxGain: cap.ownerAudio?.profile === 'webrtc-apm' && cap.ownerAudio.maxGain === 2 ? 2 : 1,
              modes: cap.ownerAudio?.profile === 'webrtc-apm' ? cap.ownerAudio.noiseModes : undefined
            }
          : undefined
      )
      .catch(() => undefined)
  ]).finally(() => clearTimeout(timer));
}

let owner: OwnerSession | undefined;
let latestSeat: Capability;
let seatListener: ((cap: Capability) => void) | undefined;
let browserOnly = false;

/** A seat the server took back is a failure, unless the user turned native voice off. */
function seatLost(): Failure | undefined {
  return getInstalledCallPorts()?.platform.desktop.nativeVoicePreference === 'off'
    ? undefined
    : { reason: 'admission_revoked' };
}

function errorCode(error: unknown): unknown {
  return typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined;
}

/**
 * Codes the shell answers with once the helper is gone. Any command can meet
 * them before the helper's own fault event arrives.
 */
const HELPER_LOST: ReadonlySet<unknown> = new Set([
  'pipe-error',
  'helper-exited',
  'helper-unavailable',
  'heartbeat-lost',
  'request-timeout',
  'session-stopped'
]);

/** A refused command, keeping the helper's code for the report. */
function refused(message: string, result: unknown): Error {
  return Object.assign(Error(message), { code: errorCode(result) });
}

/** The server said no, or could not be heard. */
function admissionFailure(error: unknown): Failure {
  try {
    const failure = getInstalledCallPorts()?.transport.failure(error);
    if (failure && failure.status >= 400 && failure.code) return { reason: 'admission_refused', code: failure.code };
  } catch {
    // Classifying must not stop the fallback that asked for it.
  }
  return { reason: 'admission_unreachable' };
}

export function hasNativeOwner(): boolean {
  return !!owner || hasNativePrivateCall();
}
export function skipReceiveCompanion(): boolean {
  return hasNativeOwner() || browserOnly;
}

// Install before realtime.join, which may deliver the personal snapshot synchronously.
export function waitForOwnerSeat(): Promise<() => Capability> {
  latestSeat = undefined;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      if (seatListener === finish) seatListener = undefined;
      reject(new Error('Personal voice seat timed out'));
    }, 10_000);
    const finish = (cap: Capability) => {
      clearTimeout(timer);
      if (seatListener === finish) seatListener = undefined;
      latestSeat = cap;
      resolve(() => latestSeat);
    };
    seatListener = finish;
  });
}

export function applyOwnerSeat(cap: Capability): void {
  latestSeat = cap;
  seatListener?.(cap);
  if (
    owner &&
    (!cap?.ownerV2 ||
      cap.stage !== 'receive' ||
      cap.generation !== owner.seat.generation ||
      (owner.mixed && !cap.mixedV1))
  )
    void owner.fallback('connection', seatLost());
}

export function revokeOwnerSeat(generation: string): void {
  if (latestSeat?.generation === generation) latestSeat = undefined;
  if (owner?.seat.generation === generation) void owner.fallback('connection', seatLost());
}

export function resetNativeOwner(): void {
  latestSeat = undefined;
  seatListener?.(undefined);
  const old = owner;
  owner = undefined;
  browserOnly = false;
  old?.stop();
  resetNativePrivateCall();
  releaseNativeCapture();
}

export function syncNativeOwner(): void {
  owner?.sync(true);
  syncNativePrivateCall();
}

export function applyNativeInputSettings(input: { microphoneDeviceId?: string; gateThresholdDb?: number }): void {
  if (!hasNativeOwner()) return;
  if (input.microphoneDeviceId !== undefined) state.microphoneDeviceId = input.microphoneDeviceId;
  if (input.gateThresholdDb !== undefined) state.gateThresholdDb = input.gateThresholdDb;
}

export function getBrowserVideoRoom(): Room | null {
  return owner?.videoRoom ?? state.livekitRoom;
}

export function prepareBrowserVideo(sources: readonly OwnerMediaSource[]): Promise<boolean> | undefined {
  return owner?.prepareVideo(sources) ?? requirePrivateBrowserMedia();
}

export function canTryOwnerRawVideo(): boolean {
  return owner?.canStartRawVideo() === true;
}

export function tryOwnerRawVideo(
  track: MediaStreamTrack,
  profile: NativeRawVideoProfile,
  isCurrent: () => boolean
): Promise<boolean> | undefined {
  return owner?.startRawVideo(track, profile, isCurrent);
}

export function hasOwnerRawVideo(source: NativeRawVideoProfile['source']): boolean {
  return owner?.rawVideoSource === source;
}

export function stopOwnerRawVideo(source: NativeRawVideoProfile['source']): Promise<void> | undefined {
  return owner?.stopRawVideo(source);
}

export function requireBrowserMedia(reason: OwnerHandoffReason = 'media'): Promise<boolean> | undefined {
  return (
    owner?.fallback(reason, reason === 'connection' ? { reason: 'realtime_disconnected' } : undefined) ??
    requirePrivateBrowserMedia()
  );
}

export function connectNativeOwner(
  candidate: Candidate,
  generation: string,
  browser: (reason: OwnerHandoffReason, microphoneCut: boolean) => Promise<boolean>,
  onFailure: () => void,
  runHandoff: RunNativeHandoff
): Promise<boolean> {
  const { roomId, peerId, sessionToken } = state;
  const next = new OwnerSession(
    candidate,
    { roomId, peerId, sessionToken, version: 2, generation },
    browser,
    onFailure,
    candidate.mixed && latestSeat?.mixedV1 === true,
    runHandoff
  );
  owner = next;
  return next.connect();
}

function hasVideoDemand(rawSource?: NativeRawVideoProfile['source']): boolean {
  return !!(
    (rawSource !== 'camera' && state.localCameraStream) ||
    (rawSource !== 'screen' && state.localScreenStream) ||
    state.screenSubscribedPeerIds.size ||
    [...state.peers.values()].some((p) => !p.isLocal && (p.camera || p.screen))
  );
}

function supported(candidate: Candidate, noiseMode: NoiseMode, mixed: boolean): boolean {
  return (
    getInstalledCallPorts()?.platform.desktop.nativeVoicePreference === 'on' &&
    !state.callId &&
    (!state.outputDeviceId || state.outputDeviceId === 'default') &&
    !state.localAppAudioSuppressed &&
    resolveNoiseMode(state.noiseMode, state.autoNoiseRelieved) === noiseMode &&
    (candidate.modes ? candidate.modes.includes(noiseMode) : noiseMode === 'browser') &&
    state.microphoneVolume >= 0 &&
    state.microphoneVolume <= candidate.maxGain * 100 &&
    (mixed || getStoredNotificationVolume() === 0) &&
    (candidate.apm || !hasMicrophoneCaptureIntent())
  );
}

async function browserInputLabel(id: string): Promise<string | null | undefined> {
  if (!id || id === 'default') return null;
  const devices = await navigator.mediaDevices?.enumerateDevices().catch(() => undefined);
  const inputs = listPhysicalDevices(devices ?? [], 'audioinput');
  const label = inputs
    .find((d) => d.deviceId === id)
    ?.label.trim()
    .toLowerCase();
  return label && inputs.filter((d) => d.label.trim().toLowerCase() === label).length === 1 ? label : undefined;
}

function processing(noiseMode: NoiseMode | undefined) {
  return {
    ...(noiseMode && { noiseMode }),
    gain: state.microphoneVolume / 100,
    gateThreshold:
      state.microphoneMode === 'push-to-talk' || state.gateThresholdDb <= GATE_THRESHOLD_MIN_DB
        ? 0
        : dbToAmplitude(state.gateThresholdDb)
  };
}

class OwnerSession {
  readonly operationId = crypto.randomUUID();
  private leaseId = '';
  private requested = false;
  private confirmedRefusal = false;
  private inputId = '';
  private endpoint: string | null = null;
  private companion?: NativeOwnerMedia;
  private rawVideo?: NativeOwnerRawVideo;
  private readonly requestedSources = new Set<OwnerMediaSource>();
  private mediaTransition?: { target: string; done: Promise<boolean> };
  private browserPlayout?: Promise<Awaited<ReturnType<typeof beginOwnerBrowserPlayout>>>;
  private mediaRetired?: Promise<boolean>;
  private readonly playout = new ExclusivePlayoutWatch(() => {
    void this.fallback('connection', { reason: 'stats_stalled' });
  });
  /** What a failure of the running start step means; API steps are classified by their error. */
  private startStep: NativeVoiceFailureReason | 'admission' = 'start_failed';
  private readonly noiseMode = resolveNoiseMode(state.noiseMode, state.autoNoiseRelieved);
  private appliedProcessing = '';
  private processingPending = false;
  private lastClosedSequence = 0;
  private init?: Promise<void>;
  private switching?: Promise<boolean>;
  private closed = false;
  private started = false;
  private armed = false;
  /** Wakes `start()` when a capture command settles or the session stops. */
  private commandSettled = () => {};
  private detach?: () => void;
  private unwatch?: () => void;
  private timer?: ReturnType<typeof setTimeout>;
  private expires?: ReturnType<typeof setTimeout>;
  /** The last microphone command sent; `micPending` until the shell answers that one. */
  private mic: boolean | undefined;
  private micPending = false;
  private micSequence = 0;
  private micPressId: number | undefined;
  private releasedPressId: number | undefined;
  private media?: OwnerMediaSnapshot;
  private reading: Promise<void> | undefined;
  private buffered: OwnerMediaSnapshot | undefined;
  private stopped: Promise<boolean> = Promise.resolve(true);
  private mapped = false;
  private lastSettings = '';
  /** A failure turned off a microphone the user meant to have open. */
  private microphoneCut = false;
  private readonly settingsChanged = (options?: { devicesChanged?: boolean }) => {
    if (options?.devicesChanged && this.endpoint) {
      void this.fallback('profile');
      return;
    }
    this.sync();
  };

  constructor(
    private readonly candidate: Candidate,
    readonly seat: NativeVoiceOwnerStatusRequest,
    private readonly browser: (reason: OwnerHandoffReason, microphoneCut: boolean) => Promise<boolean>,
    private readonly failed: () => void,
    readonly mixed: boolean,
    private readonly runHandoff: RunNativeHandoff
  ) {}

  get videoRoom(): Room | undefined {
    return this.companion?.room;
  }

  get rawVideoSource() {
    return this.rawVideo?.source;
  }

  canStartRawVideo(): boolean {
    return (
      this.current &&
      this.armed &&
      !!this.rawVideo &&
      !this.rawVideo.source &&
      !this.requestedSources.size &&
      !state.callId &&
      !state.videoRelieved
    );
  }

  async startRawVideo(
    track: MediaStreamTrack,
    profile: NativeRawVideoProfile,
    current: () => boolean
  ): Promise<boolean> {
    const raw = this.rawVideo;
    if (!raw || !this.canStartRawVideo()) return false;
    const started = await raw.start(track, profile, () => this.current && current());
    if (started && this.current && current()) return true;
    await raw.stop(profile.source);
    return false;
  }

  stopRawVideo(source: NativeRawVideoProfile['source']): Promise<void> | undefined {
    if (this.rawVideo?.source !== source) return;
    return this.rawVideo.stop(source);
  }

  async prepareVideo(sources: readonly OwnerMediaSource[]): Promise<boolean> {
    if (this.switching) return this.switching;
    if (!this.current) return false;
    if (!this.armed || !this.companion) return this.fallback('media');
    if (sources.length && this.rawVideoSource) return this.fallback('media');
    for (const source of sources) this.requestedSources.add(source);
    let transition = this.routeVideo(true);
    while (transition) {
      if (!(await transition.done)) return false;
      if (this.switching) return this.switching;
      if (transition === this.mediaTransition) break;
      transition = this.mediaTransition;
    }
    return this.current && !!this.videoRoom;
  }

  private routeVideo(needed: boolean) {
    if (!this.companion) return;
    const sources = [...this.requestedSources].sort();
    const demand = needed || sources.length > 0;
    const target = demand ? JSON.stringify(sources) : 'idle';
    if (this.mediaTransition?.target !== target) {
      const result = demand ? this.companion.ensure(sources) : this.companion.idle();
      const done = result.then((ok) => (ok ? this.current : this.fallback('media', { reason: 'media_failed' })));
      this.mediaTransition = { target, done };
    }
    return this.mediaTransition;
  }

  private syncVideo(needed: boolean, refreshSubscriptions: boolean): void {
    if (!this.companion) return;
    if (this.rawVideoSource !== 'camera' && state.localCameraStream) this.requestedSources.add('camera');
    else if (!state.cameraStarting) this.requestedSources.delete('camera');
    if (this.rawVideoSource !== 'screen' && state.localScreenStream) {
      this.requestedSources.add('screen_share');
      if (state.localScreenStream.getAudioTracks().some((track) => track.readyState !== 'ended'))
        this.requestedSources.add('screen_share_audio');
      else this.requestedSources.delete('screen_share_audio');
    } else if (!state.screenStarting) {
      this.requestedSources.delete('screen_share');
      this.requestedSources.delete('screen_share_audio');
    }
    // A roster revision can revoke a track without an SDK event.
    if (refreshSubscriptions) this.companion.sync();
    this.routeVideo(needed);
  }

  private get current() {
    return owner === this && !this.closed;
  }
  private get call() {
    return { callId: this.leaseId, leaseId: this.leaseId };
  }

  async connect(): Promise<boolean> {
    this.init = this.start();
    try {
      await this.init;
    } catch (error) {
      if (owner === this)
        return this.fallback(
          'connection',
          this.startStep === 'admission' ? admissionFailure(error) : { reason: this.startStep, code: errorCode(error) }
        );
    }
    return this.switching ?? this.current;
  }

  private compatible(): boolean {
    if (!this.mixed && hasVideoDemand()) {
      void this.fallback('media');
      return false;
    }
    if (!supported(this.candidate, this.noiseMode, this.mixed) || state.microphoneDeviceId !== this.inputId) {
      void this.fallback('profile');
      return false;
    }
    return true;
  }

  private async start(): Promise<void> {
    const { bridge, api } = this.candidate;
    const cutoff = pendingNativeCaptureCutoff();
    if (cutoff && !(await cutoff)) throw Error('Previous microphone cutoff unresolved');
    this.inputId = state.microphoneDeviceId;
    const label = await browserInputLabel(this.inputId);
    if (!this.current) return;
    if (!this.compatible()) return;
    if (label === undefined) {
      void this.fallback('profile');
      return;
    }
    if (!reserveNativeCapture()) {
      void this.fallback('profile');
      return;
    }
    this.requested = true;
    this.startStep = 'admission';
    const grant = await api
      .admit({
        ...this.seat,
        operationId: this.operationId,
        previousLeaseId: null,
        target: 'native'
      })
      .catch((error: unknown) => {
        const failure = getInstalledCallPorts()?.transport.failure(error);
        this.confirmedRefusal =
          !!failure &&
          ((failure.status === 403 && ['native_voice_off', 'native_voice_ineligible'].includes(failure.code)) ||
            (failure.status === 409 && ['native_voice_stale', 'native_voice_capacity'].includes(failure.code)) ||
            (failure.status === 429 && failure.code === 'rate_limited'));
        throw error;
      });
    this.startStep = 'admission_refused';
    if (
      grant.operationId !== this.operationId ||
      grant.generation !== this.seat.generation ||
      grant.identity !== nativeVoiceOwnerIdentity(this.seat.peerId, grant.leaseId)
    )
      throw Error('Invalid owner admission');
    this.leaseId = grant.leaseId;
    if (!this.current) return;
    this.startStep = 'admission_expired';
    if (grant.expiresAt <= Date.now()) throw Error('Owner lease expired');
    if (!this.compatible()) return;
    this.detach = bridge.onEvent((event) => {
      if (!this.current || event.callId !== this.leaseId) return;
      if (event.kind === 'owner-media') this.receive(event);
      if (event.kind === 'stats') {
        observeOwnerPlayout(this.leaseId, event);
        this.playout.observe(event);
      }
      if (event.kind === 'fault' || event.kind === 'stopped') {
        this.cutMicrophone();
        void this.fallback(
          'connection',
          event.kind === 'fault' ? { reason: 'helper_fault', code: event.code } : { reason: 'helper_stopped' }
        );
        return;
      }
      if (event.kind === 'transport' && event.state !== 'connected')
        void this.fallback('connection', { reason: 'transport_disconnected' });
      if (event.kind === 'device' && !state.outputMuted && !event.effectiveOutputDeviceId)
        void this.fallback('connection', { reason: 'output_lost' });
    });
    this.started = true;
    this.startStep = 'start_failed';
    const joined = await bridge.startOwner({
      ...this.call,
      token: grant.token,
      url: grant.url,
      room: grant.room,
      generation: grant.generation,
      identity: grant.identity,
      expiresAt: grant.expiresAt,
      muted: true,
      outputDeviceId: null,
      tracks: []
    });
    if (!this.current) {
      await bridge.stop({ callId: this.leaseId });
      return;
    }
    this.startStep = 'start_refused';
    if (!joined.ok) throw refused('Owner start refused', joined);
    noteNativeVoiceStarted();
    this.startStep = 'start_failed';
    if (label !== null) {
      const inputs = await bridge.listOwnerInputs(this.call);
      if (!this.current) return;
      if ((await browserInputLabel(this.inputId)) !== label) {
        void this.fallback('profile');
        return;
      }
      if (!this.current) return;
      const matches = inputs.filter((input) => input.name.trim().toLowerCase() === label);
      if (matches.length !== 1 || !matches[0]?.id || state.microphoneDeviceId !== this.inputId) {
        void this.fallback('profile');
        return;
      }
      this.endpoint = matches[0].id;
    }
    this.startStep = 'snapshot_failed';
    await this.read();
    if (!this.current) return;
    this.startStep = 'admission';
    const ack = await api.lease('activate', { ...this.seat, leaseId: this.leaseId });
    if (!this.current) return;
    this.startStep = 'admission_refused';
    if (ack.leaseId !== this.leaseId || ack.expiresAt <= Date.now()) throw Error('Owner activation refused');
    if (!this.compatible()) return;
    const settings = processing(this.candidate.modes ? this.noiseMode : undefined);
    this.startStep = 'processing_failed';
    const configured = await bridge.setOwnerProcessing({ ...this.call, ...settings }).catch(() => undefined);
    if (!this.current) return;
    if (!configured?.ok) {
      this.cutMicrophone();
      throw refused('Owner processing refused', configured);
    }
    this.appliedProcessing = JSON.stringify(settings);
    if (!this.compatible()) return;
    this.startStep = 'start_failed';
    const armed = await bridge.armOwner({ ...this.call, expiresAt: ack.expiresAt });
    if (!this.current) return;
    this.startStep = 'start_refused';
    if (!armed.ok) throw refused('Owner arm refused', armed);
    this.startStep = 'media_failed';
    if (this.mixed) {
      if (!bridge.pushOwnerPlayout || !api.media) throw Error('Mixed media unavailable');
      // The helper is armed but physical input remains closed until the render
      // reference has accepted its first PCM block.
      const push = bridge.pushOwnerPlayout.bind(bridge);
      this.browserPlayout = beginOwnerBrowserPlayout(
        async (sequence, pcm) => {
          if (!this.current) return false;
          const result = await push({ ...this.call, generation: this.seat.generation, sequence, pcm });
          // Before arming, the start itself reports the refusal.
          if (!result.ok && this.current && this.armed)
            void this.fallback('media', { reason: 'media_failed', code: errorCode(result) });
          return this.current && result.ok;
        },
        () => {
          if (this.current) void this.fallback('media', { reason: 'media_failed' });
        }
      );
      await this.browserPlayout;
      if (!this.current) return;
      const [{ NativeOwnerMedia }, { bindMixedMediaReceiver, syncLiveKitParticipants }] = await Promise.all([
        import('./native-owner-media'),
        import('./livekit/remote-participants')
      ]);
      if (!this.current) return;
      this.companion = new NativeOwnerMedia(
        {
          roomId: this.seat.roomId,
          peerId: this.seat.peerId,
          sessionToken: this.seat.sessionToken,
          generation: this.seat.generation,
          leaseId: this.leaseId
        },
        () => this.current,
        () => {
          if (this.current) void this.fallback('media', { reason: 'media_failed' });
        },
        api.media,
        { bind: bindMixedMediaReceiver, sync: syncLiveKitParticipants }
      );
    }
    this.armed = true;
    noteNativeVoiceHandedOff();
    this.startStep = 'start_failed';
    const send = bridge.ownerRawVideo?.bind(bridge);
    const authorize = api.rawVideo?.bind(api);
    if (this.mixed && this.candidate.rawVideo && joined.rawVideoVersion === 1 && send && authorize) {
      this.rawVideo = new NativeOwnerRawVideo(
        (command) => send({ ...this.call, generation: this.seat.generation, ...command }),
        async (source) => {
          try {
            const result = await authorize({
              ...this.seat,
              leaseId: this.leaseId,
              camera: source === 'camera',
              screen: source === 'screen'
            });
            if (result.leaseId === this.leaseId && result.expiresAt > Date.now()) return true;
          } catch (error) {
            const status = getInstalledCallPorts()?.transport.failure(error)?.status;
            if (source && (status === 403 || status === 404 || status === 409)) return false;
          }
          if (this.current) void this.fallback('media', { reason: 'media_failed' });
          return false;
        },
        () => {
          if (this.current) void this.fallback('media', { reason: 'media_failed' });
        },
        joined.rawVideoDemandVersion === 1
      );
    }
    beginOwnerPlayout(this.leaseId);
    nativeReceiveRoute.settingsChanged = this.settingsChanged;
    this.unwatch = watch(
      () => [
        state.noiseMode,
        state.autoNoiseRelieved,
        state.microphoneVolume,
        state.gateThresholdDb,
        state.microphoneDeviceId,
        state.outputDeviceId,
        state.localAppAudioSuppressed,
        state.outputMuted,
        state.localCameraStream,
        state.cameraStarting,
        state.localScreenStream,
        state.screenStarting,
        state.videoRelieved,
        state.self?.serverMuted
      ],
      () => this.sync(),
      { flush: 'sync' }
    );
    this.schedule(ack.expiresAt);
    this.sync();
    while (this.current && (this.micPending || this.processingPending))
      await new Promise<void>((resolve) => {
        this.commandSettled = resolve;
      });
  }

  private schedule(expiry: number) {
    clearTimeout(this.expires);
    this.expires = setTimeout(
      () => void this.fallback('connection', { reason: 'admission_expired' }),
      Math.max(0, expiry - Date.now())
    );
    this.timer = setTimeout(() => void this.renew(), 20_000);
  }

  private async renew() {
    let step: 'server' | 'lease' | 'helper' = 'server';
    try {
      const ack = await this.candidate.api.lease('renew', { ...this.seat, leaseId: this.leaseId });
      if (!this.current) return;
      step = 'lease';
      if (ack.leaseId !== this.leaseId || ack.expiresAt <= Date.now()) throw Error('Owner lease expired');
      step = 'helper';
      const result = await this.candidate.bridge.renewOwner({ ...this.call, expiresAt: ack.expiresAt });
      if (!this.current) return;
      if (!result.ok) throw refused('Owner renewal refused', result);
      this.schedule(ack.expiresAt);
    } catch (error) {
      const server = step === 'server' ? admissionFailure(error) : undefined;
      void this.fallback(
        'connection',
        server
          ? { ...server, reason: server.reason === 'admission_unreachable' ? 'renewal_unreachable' : server.reason }
          : step === 'lease'
            ? { reason: 'admission_refused' }
            : { reason: 'renewal_failed', code: errorCode(error) }
      );
    }
  }

  private receive(snapshot: OwnerMediaSnapshot) {
    if (snapshot.generation !== this.seat.generation || snapshot.sequence <= (this.media?.sequence ?? 0)) return;
    if (!this.media || this.reading || snapshot.sequence !== this.media.sequence + 1) {
      if (!this.buffered || snapshot.sequence > this.buffered.sequence) this.buffered = snapshot;
      if (this.media && !this.reading)
        void this.read().catch(() => this.fallback('connection', { reason: 'snapshot_failed' }));
      return;
    }
    this.media = snapshot;
    this.sync();
  }

  private read(): Promise<void> {
    this.reading ??= this.resync();
    return this.reading;
  }

  private async resync(): Promise<void> {
    for (let attempt = 0; attempt < 3; attempt++) {
      const snapshot = await this.candidate.bridge.readOwnerMedia(this.call);
      if (!this.current) return;
      if (snapshot.generation !== this.seat.generation || snapshot.sequence < (this.media?.sequence ?? 0))
        throw Error('Invalid owner snapshot');
      const buffered = this.buffered;
      if (buffered && buffered.sequence > snapshot.sequence + 1) continue;
      this.buffered = undefined;
      this.reading = undefined;
      this.media = buffered && buffered.sequence === snapshot.sequence + 1 ? buffered : snapshot;
      this.sync();
      return;
    }
    throw Error('Owner media could not be synchronized');
  }

  sync(refreshSubscriptions = false): void {
    if (!this.current || !this.media) return;
    const canonical = mediaOwnerIdentity(this.seat.peerId);
    if (canonical === nativeVoiceOwnerIdentity(this.seat.peerId, this.leaseId)) this.mapped = true;
    else if (this.mapped || canonical !== this.seat.peerId) {
      void this.fallback('connection', { reason: 'ownership_lost' });
      return;
    }
    const tracks: string[] = [];
    const volumes: Record<string, number> = {};
    const speakers = new Set<string>();
    if (this.rawVideoSource && state.videoRelieved) {
      void this.fallback('media');
      return;
    }
    let needsBrowserVideo = hasVideoDemand(this.rawVideoSource);
    let audibleTracks = 0;
    let audibleSpeaker = false;
    for (const remote of this.media.peers) {
      for (const track of remote.tracks) {
        const id = mediaPeerId(remote.identity, track.source);
        if (!id || id === this.seat.peerId || !state.serverPeerIds.has(id)) continue;
        const peer = state.peers.get(id);
        if (!peer) continue;
        const video = track.kind === 'video' && (track.source === 'camera' || track.source === 'screen_share');
        if (video || (track.kind === 'audio' && track.source === 'screen_share_audio')) {
          if (!this.mixed) {
            void this.fallback('media');
            return;
          }
          if (track.available && !track.muted) needsBrowserVideo = true;
          continue;
        }
        if (track.kind !== 'audio' || track.source !== 'microphone' || track.muted || !track.available) continue;
        const prefs = getParticipantAudioPreference(getParticipantAudioPreferenceKey(peer.accountUserId, id));
        if (prefs.muted) continue;
        tracks.push(track.sid);
        if (prefs.volume > 0 && !peer.muted && !peer.serverMuted) {
          audibleTracks++;
          audibleSpeaker ||= remote.speaking;
        }
        if (prefs.volume !== 1) volumes[track.sid] = prefs.volume;
        if (remote.speaking && track.subscribed && prefs.volume > 0) speakers.add(id);
      }
    }
    if (!this.compatible()) return;
    if (!this.armed) return;
    this.syncVideo(needsBrowserVideo, refreshSubscriptions);
    for (const peer of state.peers.values()) {
      if (!peer.isLocal) setParticipantSpeaking(peer, !state.outputMuted && !peer.muted && speakers.has(peer.id));
    }
    const settings = {
      tracks: tracks.sort(),
      volumes,
      masterVolume: getStoredMasterVolume() / 100,
      muted: state.outputMuted
    };
    this.playout.expect(
      audibleTracks > 0 && !settings.muted && settings.masterVolume > 0,
      audibleSpeaker,
      audibleTracks
    );
    const key = JSON.stringify(settings);
    if (this.lastSettings !== key) {
      this.lastSettings = key;
      void this.candidate.bridge
        .update({ callId: this.leaseId, ...settings })
        .then((r) => {
          if (!r.ok && this.current) void this.fallback('connection', { reason: 'update_refused', code: errorCode(r) });
        })
        .catch(() => this.fallback('connection', { reason: 'update_failed' }));
    }
    this.syncCapture();
  }

  private showLocalLevel(enabled: boolean): void {
    if (!enabled) this.lastClosedSequence = this.media?.sequence ?? 0;
    const fresh = enabled && this.media && this.media.sequence > this.lastClosedSequence;
    setParticipantSpeaking(state.self, !!fresh && !!this.media?.localSpeaking);
    useRoomDeviceUiStore().micLevelDb = amplitudeToDb(fresh ? (this.media?.localLevel ?? 0) : 0);
  }

  /**
   * Brings the helper up to the latest intent and settings. A close is sent at
   * once, even while an open is unanswered: the shell and the helper serve
   * commands in order, so the close lands last. Everything else waits for the
   * answer in flight and then sends only what is wanted by then.
   */
  private syncCapture(): void {
    if (state.self?.serverMuted) this.hardMute();
    const settings = processing(this.candidate.modes ? this.noiseMode : undefined);
    const key = JSON.stringify(settings);
    const pressId = state.microphoneMode === 'push-to-talk' ? state.pushToTalkPressId : undefined;
    // A press the shell already saw released cannot hold the microphone open.
    const wanted = hasMicrophoneCaptureIntent() && (pressId === undefined || pressId !== this.releasedPressId);
    // Gain and gate reach a running capture; only opening one waits for them.
    if (key !== this.appliedProcessing && !this.processingPending) this.applyProcessing(settings, key);
    if (!wanted) {
      if (this.mic !== false) this.setMic(false);
    } else if (
      !this.micPending &&
      (this.mic === true ? this.micPressId !== pressId : !this.processingPending && key === this.appliedProcessing)
    )
      this.setMic(true, pressId);
    this.showLocalLevel(wanted && this.mic === true && !this.micPending);
  }

  private applyProcessing(settings: ReturnType<typeof processing>, key: string): void {
    this.processingPending = true;
    void this.candidate.bridge
      .setOwnerProcessing({ ...this.call, ...settings })
      .then((result) => {
        if (!this.current) return;
        if (!result.ok) throw refused('Owner processing refused', result);
        this.processingPending = false;
        this.appliedProcessing = key;
        this.syncCapture();
      })
      .catch((error: unknown) => this.captureFailed('processing_failed', error))
      .finally(() => this.commandSettled());
  }

  private setMic(enabled: boolean, pressId?: number): void {
    const before = this.mic;
    const sequence = ++this.micSequence;
    this.mic = enabled;
    this.micPressId = pressId;
    this.micPending = true;
    const reply = this.candidate.bridge.setOwnerMic({
      ...this.call,
      enabled,
      inputDeviceId: this.endpoint,
      ...(pressId !== undefined && { pressId })
    });
    // The shell refuses an open that a close overtook; that is not a failure.
    const overtaken = (code: unknown) => sequence !== this.micSequence && code === 'session-stopped';
    void (enabled ? reply : confirmWithin(reply, CLOSE_CONFIRM_MS))
      .then((result) => {
        if (!this.current) return;
        const released = 'pttReleased' in result && !!result.pttReleased;
        if (released) this.releasedPressId = pressId;
        if (!result.ok) {
          if (overtaken(result.code)) return;
          throw refused('Owner capture command refused', result);
        }
        if (sequence !== this.micSequence) return;
        this.micPending = false;
        if (released) {
          this.micPressId = undefined;
          // Nothing was opened, but a capture that was already open may still be: close it.
          this.mic = before === false ? false : undefined;
        }
        this.syncCapture();
      })
      .catch((error: unknown) => {
        if (!overtaken(errorCode(error))) this.captureFailed(enabled ? 'capture_failed' : 'capture_interrupted', error);
      })
      .finally(() => this.commandSettled());
  }

  private captureFailed(reason: NativeVoiceFailureReason, error: unknown): void {
    if (!this.current) return;
    this.cutMicrophone();
    void this.fallback('connection', { reason, code: errorCode(error) });
  }

  /** `hardMute` after a failure: the intent it clears is what the user has to be told about. */
  private cutMicrophone(): void {
    this.microphoneCut ||= hasMicrophoneCaptureIntent();
    this.hardMute();
  }

  hardMute(): void {
    state.muted = true;
    state.pushToTalkActive = false;
    state.pushToTalkPressId = undefined;
    state.micMutedBeforeOutputMute = true;
  }

  stop(reason?: NativeVoiceFailureReason): void {
    this.closed = true;
    this.commandSettled();
    this.rawVideo?.close();
    this.playout.stop();
    this.mediaRetired ??= this.companion?.retire() ?? Promise.resolve(true);
    endOwnerPlayout(this.leaseId);
    this.showLocalLevel(false);
    for (const peer of state.peers.values()) setParticipantSpeaking(peer, false);
    clearTimeout(this.timer);
    clearTimeout(this.expires);
    this.detach?.();
    this.unwatch?.();
    if (nativeReceiveRoute.settingsChanged === this.settingsChanged) delete nativeReceiveRoute.settingsChanged;
    if (this.started) {
      this.started = false;
      const { bridge } = this.candidate;
      this.stopped = recordNativeCaptureCutoff(async () => {
        const call = { callId: this.leaseId };
        // The reason only reaches the desktop log: a stop that carries it and fails is repeated without it.
        if (reason && bridge.stopWithReason)
          await bridge.stopWithReason({ ...call, reason }).catch(() => bridge.stop(call));
        else await bridge.stop(call);
        const playout = await this.browserPlayout?.catch(() => undefined);
        await playout?.stop();
      });
    }
  }

  /** `failure` is absent for a deliberate switch. It only describes the fallback, never decides it. */
  fallback(reason: OwnerHandoffReason = 'connection', failure?: Failure): Promise<boolean> {
    if (this.switching) return this.switching;
    if (owner !== this) return Promise.resolve(false);
    if (this.armed && failure && HELPER_LOST.has(failure.code)) {
      // The same as a fault event: the user has to open the microphone again.
      this.cutMicrophone();
      reason = 'connection';
    }
    if (failure) this.report(failure);
    this.stop(failure?.reason);
    browserOnly = true;
    this.switching = this.switchToBrowser(reason).catch(() => {
      if (owner === this) this.failed();
      return false;
    });
    return this.switching;
  }

  private report({ reason, code }: Failure): void {
    try {
      noteNativeVoiceFailure(reason, code);
      const safe = safeNativeVoiceCode(code);
      log.warn('native owner fallback', { reason, ...(safe && { code: safe }) });
    } catch {
      // Diagnostics must not interrupt the teardown that follows.
    }
  }

  private async switchToBrowser(reason: OwnerHandoffReason): Promise<boolean> {
    await this.init?.catch(() => {});
    if (owner !== this) return false;
    // /legacy drains and confirms every child of this parent. A lost child
    // grant or retirement receipt can still be resolved by that parent fence.
    await this.mediaRetired;
    if (this.requested) await this.runHandoff(() => this.fence());
    if (!(await this.stopped)) throw Error('Native microphone cutoff unresolved');
    if (owner !== this) return false;
    releaseNativeCapture();
    const ok = await this.runHandoff(() => this.browser(reason, this.microphoneCut));
    if (owner !== this) return false;
    if (!ok) throw Error('Browser connection failed');
    owner = undefined;
    const { syncDeferredBrowserMicrophone } = await import('../ui/controls');
    syncDeferredBrowserMicrophone();
    const { syncAudioBusSettings } = await import('./audio-bus');
    syncAudioBusSettings();
    return true;
  }

  private async fence(): Promise<void> {
    const api = this.candidate.api;
    const seat = { ...this.seat, generation: latestSeat?.generation ?? this.seat.generation };
    if (!this.leaseId) {
      const status = await api.status(seat);
      if (this.confirmedRefusal && status.phase === 'none' && status.operationId === null && status.leaseId === null)
        return;
      if (status.operationId !== this.operationId || !status.leaseId) throw Error('Owner transfer unresolved');
      this.leaseId = status.leaseId;
    }
    if (owner !== this) return;
    try {
      const ack = await api.lease('legacy', { ...seat, leaseId: this.leaseId });
      if (ack.leaseId !== this.leaseId) throw Error('Incorrect owner fence');
    } catch (error) {
      const status = await api.status(seat).catch(() => undefined);
      if (status?.operationId !== this.operationId || status.leaseId !== this.leaseId) throw error;
      // The native lease can retire before canonical admission. Require the legacy receipt.
      if (owner !== this) return;
      const ack = await api.lease('legacy', { ...seat, leaseId: this.leaseId });
      if (ack.leaseId !== this.leaseId) throw error;
    }
  }
}
