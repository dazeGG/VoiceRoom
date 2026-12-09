import { shallowRef, watch } from 'vue';
import { t } from '@voiceroom/ui-kit/i18n';
import { showToast } from '../ui/toast';
import { parseIntent, type PrivateMediaIntent } from '../media/private-media-profiles';
import { getScreenModeForProfile, getScreenProfile } from '../media/profiles';
import type { NativeVoiceMediaSource } from '@voiceroom/shared/contracts/admission';
import type { NativeVoiceBridge, OwnerMediaSnapshot } from '../desktop-capabilities';
import type {
  PrivateAdmission,
  PrivateBridge,
  PrivateCallApi,
  PrivateCommands,
  PrivateMediaCue,
  PrivateSeat
} from '../native-private-api';
import { getInstalledCallPorts } from '../ports';
import { getCueSet } from '../media/cue-files';
import { state } from '../core/room-runtime.store';
import { GATE_THRESHOLD_MIN_DB, type NoiseMode } from '../core/config';
import {
  pendingNativeCaptureCutoff,
  recordNativeCaptureCutoff,
  releaseNativeCapture,
  reserveNativeCapture
} from '../core/native-capture-cutoff';
import { nativeReceiveRoute } from '../core/native-receive-route';
import {
  amplitudeToDb,
  dbToAmplitude,
  getParticipantAudioPreference,
  getParticipantAudioPreferenceKey,
  getStoredMasterVolume,
  getStoredNotificationVolume,
  resolveNoiseMode
} from '../core/settings';
import { useRoomDeviceUiStore } from '../core/room-device-ui.store';
import { setParticipantSpeaking } from '../room/participants';
import type { CallE2eeState } from '../core/types';
import { ExclusivePlayoutWatch } from '../media/native-playout-watch';
import { beginOwnerPlayout, endOwnerPlayout, observeOwnerPlayout } from '../media/native-playout-stats';
import type { RunNativeHandoff } from '../transport';

export type PrivateCandidate = {
  bridge: NativeVoiceBridge & PrivateBridge;
  api: PrivateCallApi;
  noiseModes: readonly NoiseMode[];
  maxGain: number;
  mixed?: 1;
};
type OpenBrowser = (seat?: PrivateSeat) => Promise<boolean>;
let session: PrivateSession | undefined;
export const privateMediaSources = shallowRef<readonly NativeVoiceMediaSource[]>([]);
export function togglePrivateMedia(source: 'camera' | 'screen_share', screenProfileId?: string) {
  return session?.toggleMedia(source, screenProfileId);
}

// Allow the 45-second ring window and the existing 10-second realtime join deadline.
const PAIR_TIMEOUT_MS = 55_000;
const canonicalPeer = (value: string) => /^c-[a-f0-9]{32}$/.test(value);

function compatible(candidate?: PrivateCandidate) {
  return (
    getInstalledCallPorts()?.platform.desktop.nativeVoicePreference === 'on' &&
    (!state.microphoneDeviceId || state.microphoneDeviceId === 'default') &&
    (!state.outputDeviceId || state.outputDeviceId === 'default') &&
    !state.localAppAudioSuppressed &&
    (!candidate || candidate.mixed === 1 || getStoredNotificationVolume() === 0) &&
    !state.localCameraStream &&
    !state.localScreenStream &&
    (candidate?.mixed === 1 || !state.screenSubscribedPeerIds.size) &&
    (candidate?.mixed === 1 || ![...state.peers.values()].some((p) => !p.isLocal && (p.camera || p.screen))) &&
    (!candidate ||
      (candidate.noiseModes.includes(resolveNoiseMode(state.noiseMode, state.autoNoiseRelieved)) &&
        state.microphoneVolume >= 0 &&
        state.microphoneVolume <= candidate.maxGain * 100))
  );
}

function hasPrivateCommands(bridge?: NativeVoiceBridge): bridge is NativeVoiceBridge & PrivateBridge {
  return !!bridge?.startPrivate && !!bridge.privateCommand && !!bridge.awaitCaptureCutoff;
}

export function probeNativePrivateCall(): Promise<PrivateCandidate | undefined> | undefined {
  const ports = getInstalledCallPorts();
  const api = ports?.transport.privateCall;
  const bridge = ports?.platform.desktop.nativeVoice;
  if (
    !state.callId ||
    ports?.identity.current().kind !== 'account' ||
    !compatible() ||
    !api ||
    !hasPrivateCommands(bridge)
  )
    return;
  let timer: ReturnType<typeof setTimeout>;
  const timeout = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => resolve(undefined), 2000);
  });
  const qualify = bridge
    .getCapability()
    .then((cap) => {
      const audio = cap.ownerAudio;
      if (
        !cap.available ||
        cap.privateVersion !== 1 ||
        audio?.profile !== 'webrtc-apm' ||
        !audio.noiseModes?.length ||
        (audio.maxGain !== 1 && audio.maxGain !== 2)
      )
        return;
      const candidate = {
        bridge,
        api,
        noiseModes: audio.noiseModes,
        maxGain: audio.maxGain,
        ...(cap.privateMediaVersion === 2 && { mixed: 1 as const })
      };
      return compatible(candidate) ? candidate : undefined;
    })
    .catch(() => undefined);
  return Promise.race([timeout, qualify]).finally(() => clearTimeout(timer));
}

export function hasNativePrivateCall() {
  return !!session?.active;
}
export function playNativePrivateCue(cue: PrivateMediaCue, volume: number, fallback: () => void): boolean {
  return session?.playCue(cue, volume, fallback) ?? false;
}
export function syncNativePrivateCall() {
  session?.sync();
}
export function requirePrivateBrowserMedia() {
  return session?.fallback();
}
export function resetNativePrivateCall() {
  const old = session;
  session = undefined;
  old?.reset();
}
export async function connectNativePrivateCall(
  candidate: PrivateCandidate,
  browser: OpenBrowser,
  failed: () => void,
  runHandoff: RunNativeHandoff = (action) => action()
) {
  if (!state.callId || session) return false;
  const next = new PrivateSession(candidate, state.callId, browser, failed, runHandoff);
  session = next;
  return next.connect();
}

class PrivateSession {
  readonly roomId = state.roomId;
  readonly local = state.peerId;
  readonly token = state.sessionToken;
  readonly operationId = crypto.randomUUID();
  private binding?: Pick<PrivateAdmission, 'generation' | 'peer'>;
  private initial?: Promise<void>;
  private switching?: Promise<boolean>;
  private stopped = false;
  private reserved = false;
  private started = false;
  private safeRefusal = false;
  private agreed = false;
  private armed = false;
  private activated = false;
  private armRevision = 0;
  private ended?: Promise<void>;

  private detach?: () => void;
  private unwatch?: () => void;
  private media?: OwnerMediaSnapshot;
  private cachedOutput = '';
  private cachedProcessing = '';
  private mic: boolean | undefined;
  private pendingMic: boolean | undefined;
  private micPressId: number | undefined;
  private releasedPressId: number | undefined;
  private lastMutedSequence = 0;
  private updatingProcessing = false;
  private mediaTask: Promise<boolean> | undefined;
  private mediaOpen = false;
  private outputIntent = '';
  private playoutQualified = false;
  private mixedUnavailable = false;
  private readonly playout = new ExclusivePlayoutWatch(() => {
    void this.fallback();
  });
  private readonly lifetime = new AbortController();
  private readonly initialNoise = resolveNoiseMode(state.noiseMode, state.autoNoiseRelieved);
  private readonly settingsChanged = () => this.sync();
  constructor(
    private readonly candidate: PrivateCandidate,
    readonly callId: string,
    private readonly browser: OpenBrowser,
    private readonly failed: () => void,
    private readonly runHandoff: RunNativeHandoff
  ) {}

  get active() {
    return !this.stopped;
  }
  private get current() {
    return (
      session === this &&
      !this.stopped &&
      state.callId === this.callId &&
      state.roomId === this.roomId &&
      state.peerId === this.local &&
      state.sessionToken === this.token
    );
  }
  private command<K extends keyof PrivateCommands>(command: K, payload: PrivateCommands[K][0]) {
    if (!this.binding) throw Error('Private call unavailable');
    return this.candidate.bridge.privateCommand({
      callId: this.callId,
      generation: this.binding.generation,
      command,
      payload
    });
  }
  // An older desktop rejects a payload with the extra `set` key; remember that and send the plain cue.
  private cueSetAccepted = true;
  private async sendCue(cue: PrivateMediaCue, volume: number) {
    if (this.cueSetAccepted) {
      try {
        return await this.command('private-media-cue', { cue, volume, set: getCueSet() });
      } catch (error) {
        if (!this.current) throw error;
        this.cueSetAccepted = false;
      }
    }
    return this.command('private-media-cue', { cue, volume });
  }
  playCue(cue: PrivateMediaCue, volume: number, fallback: () => void): boolean {
    if (!this.candidate.mixed || !this.current) return false;
    if (volume === 0) return true;
    const fencedCue = async () => {
      if ((await this.fallback()) && state.callId === this.callId) fallback();
    };
    const play = async () => {
      // The room join cue can arrive before either peer finishes the key agreement.
      // Keep that cue silent while the trusted output is being qualified.
      if (!this.binding || !this.agreed) return;
      if (this.mediaTask) await this.mediaTask;
      if (!this.current || !this.playoutQualified) return;
      const result = await this.sendCue(cue, volume);
      if (!result.handled && this.current) await fencedCue();
    };
    void play().catch(() => (this.current ? fencedCue() : undefined));
    return true;
  }
  async connect() {
    this.initial = this.start();
    try {
      await this.initial;
    } catch {
      if (this.current) return this.fallback();
    }
    if (session === this && !this.current && !this.stopped) resetNativePrivateCall();
    return this.switching ?? this.current;
  }
  // room.ts has the request-correlated receipt for our own current seat. The outbound caller
  // can receive that receipt while the other account is still ringing. No token is minted then.
  private waitForPairedRoster(): Promise<string> {
    const paired = () => {
      const [peer] = state.serverPeerIds;
      return state.serverPeerSyncReady &&
        state.serverPeerIds.size === 1 &&
        peer &&
        peer !== this.local &&
        canonicalPeer(peer)
        ? peer
        : undefined;
    };
    const peer = paired();
    if (peer) return Promise.resolve(peer);
    return new Promise((resolve, reject) => {
      const stop = watch(() => [this.current, paired()], check, { flush: 'sync' });
      const timer = setTimeout(cancel, PAIR_TIMEOUT_MS);
      const signal = this.lifetime.signal;
      signal.addEventListener('abort', cancel, { once: true });
      const cleanup = () => {
        stop();
        clearTimeout(timer);
        signal.removeEventListener('abort', cancel);
      };
      function cancel() {
        cleanup();
        reject(Error('Private call did not acquire both seats'));
      }
      const current = () => this.current;
      function check() {
        if (signal.aborted || !current()) {
          cancel();
          return;
        }
        const ready = paired();
        if (ready) {
          cleanup();
          resolve(ready);
        }
      }
      check();
    });
  }

  private async start() {
    const cutoff = pendingNativeCaptureCutoff();
    if (cutoff && !(await cutoff)) {
      this.safeRefusal = false;
      throw Error('Unconfirmed capture cutoff');
    }
    if (!this.current) return;
    const paired = await this.waitForPairedRoster();
    if (!this.current) return;
    this.safeRefusal = true;
    if (!compatible(this.candidate) || !reserveNativeCapture()) throw Error('Native capture unavailable');
    this.reserved = true;
    this.safeRefusal = false;
    const acquire = () =>
      this.candidate.mixed
        ? this.candidate.api.bootstrap(this.callId, this.token, this.operationId, this.candidate.mixed)
        : this.candidate.api.bootstrap(this.callId, this.token, this.operationId);
    let grant: PrivateAdmission;
    for (let attempt = 0; ; attempt++) {
      try {
        grant = await acquire();
        break;
      } catch (error) {
        const f = getInstalledCallPorts()?.transport.failure(error);
        this.safeRefusal = f?.status === 403 && ['native_voice_off', 'native_voice_ineligible'].includes(f.code);
        if (!this.current || this.safeRefusal || attempt > 0) throw error;
      }
    }
    if (
      grant.callId !== this.callId ||
      grant.roomId !== this.roomId ||
      grant.identity !== this.local ||
      !/^c-[a-f0-9]{32}$/.test(grant.peer) ||
      grant.identity === grant.peer ||
      !/^[a-f0-9]{32}$/.test(grant.generation)
    ) {
      throw Error('Invalid private call admission');
    }
    const { peer: remotePeer, generation } = grant;
    this.binding = { peer: remotePeer, generation };
    if (!this.current) return;
    if (paired !== remotePeer || !state.serverPeerIds.has(remotePeer) || !state.serverPeerSyncReady)
      throw Error('Private participant outside roster');
    const { bridge } = this.candidate;
    let joined = false;
    let latestStatus: CallE2eeState | undefined;
    this.detach = bridge.onEvent((event) => {
      if (!this.current || event.callId !== generation) return;
      if (event.kind === 'private-status') {
        latestStatus = { phase: event.phase, code: event.code, failure: event.failure };
        if (joined) this.agreementStatus(latestStatus);
      } else if (event.kind === 'stats') {
        observeOwnerPlayout(generation, event);
        if (this.armed) this.playout.observe(event);
      } else if (event.kind === 'owner-media') {
        if (event.generation !== generation || (this.media && event.sequence <= this.media.sequence)) return;
        // Every event is a complete snapshot, including after a skipped sequence.
        this.media = event;
        this.sync();
      } else if (event.kind === 'fault' || event.kind === 'stopped') {
        this.captureFailed();
      } else if (
        (event.kind === 'transport' && event.state !== 'connected') ||
        (event.kind === 'device' && !state.outputMuted && !event.effectiveOutputDeviceId)
      )
        void this.fallback();
    });
    this.started = true;
    const join = await bridge.startPrivate({
      callId: grant.callId,
      role: state.callE2eeInitiator ? 'initiator' : 'responder',
      ...(this.candidate.mixed && { seatToken: this.token }),
      generation: grant.generation,
      peer: grant.peer,
      localPeer: grant.identity,
      room: grant.room,
      url: grant.url,
      token: grant.token,
      muted: true,
      tracks: []
    });
    if (!this.current) return;
    if (!join.ok) throw Error('Native private join failed');
    // A report may overtake the snapshot response or the start receipt.
    latestStatus = undefined;
    const initialStatus = await this.command('private-status', {});
    if (!this.current) return;
    joined = true;
    this.agreementStatus(latestStatus ?? initialStatus);
    if (!this.current) return;
    nativeReceiveRoute.settingsChanged = this.settingsChanged;
    this.unwatch = watch(
      () => [
        state.roomId,
        state.peerId,
        state.sessionToken,
        state.callId,
        state.muted,
        state.outputMuted,
        state.self?.serverMuted,
        state.pushToTalkActive,
        state.pushToTalkPressId,
        state.microphoneMode,
        state.microphoneVolume,
        state.gateThresholdDb,
        state.noiseMode,
        state.microphoneDeviceId,
        state.cameraDeviceId,
        state.outputDeviceId,
        state.autoNoiseRelieved,
        state.localAppAudioSuppressed,
        state.localCameraStream,
        state.localScreenStream,
        state.viewedScreenPeerId,
        state.screenMuted,
        state.screenVolume,
        state.serverPeerIds.has(remotePeer),
        state.serverPeerSyncReady
      ],
      () => this.sync(),
      { flush: 'sync' }
    );
    this.sync();
  }

  private agreementStatus(status: CallE2eeState) {
    if (!this.current || !this.binding) return;
    if (!state.serverPeerSyncReady || !state.serverPeerIds.has(this.binding.peer)) {
      void this.fallback();
      return;
    }
    state.callE2ee = status;
    if (status.phase === 'secured' && status.code?.length === 4) {
      if (!this.agreed) {
        this.agreed = true;
        void this.arm(++this.armRevision).catch(() => this.captureFailed());
      }
      return;
    }
    this.playout.stop();
    endOwnerPlayout(this.binding.generation);
    this.agreed = false;
    this.armed = false;
    this.mediaOpen = false;
    this.playoutQualified = false;
    privateMediaSources.value = [];
    ++this.armRevision;
    this.cachedOutput = '';
    this.showLevel(false);
    if (this.pendingMic === true) {
      this.captureFailed();
      return;
    }
    this.mic = undefined;
    if (status.phase !== 'agreeing') void this.fallback();
  }

  private async arm(revision: number) {
    const binding = this.binding;
    if (!binding) return;
    if (!this.activated) {
      const activation = await this.candidate.api.activate(this.callId, this.token, binding.generation);
      if (activation.ok !== true) throw Error('Private activation refused');
      this.activated = true;
    }
    if (!this.current || !this.agreed || this.armRevision !== revision) return;
    const processing = this.processing();
    const settings = await this.command('owner-processing', processing);
    if (!settings.applied) throw Error('Private processing refused');
    if (!this.current || !this.agreed || this.armRevision !== revision) return;
    this.cachedProcessing = JSON.stringify(processing);
    const receipt = await this.command('owner-arm', {});
    if (receipt.armed !== true) throw Error('Private arm refused');
    if (!this.current || !this.agreed || this.armRevision !== revision) return;
    beginOwnerPlayout(binding.generation);
    this.armed = true;
    this.sync();
    if (this.candidate.mixed) {
      if (this.mixedUnavailable || !(await this.openMedia({ sources: [] }))) {
        if (this.current && this.agreed && this.armRevision === revision) void this.fallback();
        return;
      }
      if (!this.current || !this.agreed || this.armRevision !== revision) return;
      this.playoutQualified = true;
      this.sync();
    }
  }
  private screenProfileId: string | undefined;

  toggleMedia(source: 'camera' | 'screen_share', screenProfileId?: string): Promise<boolean> | undefined {
    if (source === 'camera' && state.cameraDeviceId && state.cameraDeviceId !== 'default') return;
    if (!this.candidate.mixed || this.mixedUnavailable || !this.armed || !this.current) return;
    if (this.mediaTask) return Promise.resolve(false);
    const old = privateMediaSources.value;
    if (
      source === 'screen_share' &&
      old.includes('screen_share') &&
      screenProfileId &&
      screenProfileId !== this.screenProfileId
    ) {
      showToast(t('Изменение качества во время приватной демонстрации недоступно'));
      return Promise.resolve(false);
    }
    const sources: NativeVoiceMediaSource[] = old.includes(source)
      ? old.filter((item) => item !== source && (source !== 'screen_share' || item !== 'screen_share_audio'))
      : [...old, source];
    if (source === 'screen_share' && !old.includes(source)) sources.push('screen_share_audio');
    const intent = parseIntent({
      sources,
      ...(sources.includes('screen_share') && {
        screenProfileId: old.includes('screen_share') ? this.screenProfileId : screenProfileId
      })
    });
    if (!intent) return Promise.resolve(false);
    return this.openMedia(intent);
  }

  private openMedia(intent: PrivateMediaIntent): Promise<boolean> {
    let restoreIdle = false;
    this.mediaTask ??= (async () => {
      if (this.mediaOpen) {
        this.playoutQualified = false;
        if (this.pendingMic === true) {
          this.captureFailed();
          return false;
        }
        // Keep capture sealed during host replacement, before removing its AEC reference.
        const disabled = await this.command('owner-mic', { enabled: false, inputDevice: null });
        if (disabled.enabled || !this.current || !this.armed) return false;
        this.mic = false;
        await this.command('private-media-stop', {});
        this.mediaOpen = false;
        privateMediaSources.value = [];
      }
      if (!this.current || !this.armed) return false;
      const result = await this.command('private-media-open', intent);
      if (!this.current || !this.armed) return false;
      if (!result.ok) {
        if (result.code === 'unsupported-profile') showToast(t('Не удалось показать экран'));
        restoreIdle = intent.sources.length > 0;
        return false;
      }
      const reported = parseIntent({
        sources: result.sources,
        ...(result.screenProfileId !== undefined && { screenProfileId: result.screenProfileId })
      });
      if (!reported || reported.sources.some((source) => !intent.sources.includes(source))) {
        throw Error('Invalid private media receipt');
      }
      this.mediaOpen = true;
      this.playoutQualified = true;
      this.outputIntent = '';
      this.sync();
      this.screenProfileId = reported.screenProfileId;
      if (reported.screenProfileId) {
        const profile = getScreenProfile(reported.screenProfileId);
        state.localScreenProfileId = profile.id;
        state.localScreenQualityId = profile.qualityId;
        state.localScreenFpsId = profile.fpsId;
        state.localScreenMode = getScreenModeForProfile(profile.id);
      }
      privateMediaSources.value = reported.sources;
      if (reported.sources.includes('camera') && state.cameraDeviceId && state.cameraDeviceId !== 'default') {
        await this.fallback();
        return false;
      }
      return true;
    })()
      .catch(async () => {
        this.mixedUnavailable = true;
        this.sync();
        if (this.mediaOpen || intent.sources.length) await this.fallback();
        return false;
      })
      .finally(() => {
        this.mediaTask = undefined;
        if (restoreIdle && this.current && this.armed) {
          void this.openMedia({ sources: [] }).then((ok) => {
            if (!ok) void this.fallback();
          });
        }
      });
    return this.mediaTask;
  }

  private processing() {
    return {
      gain: state.microphoneVolume / 100,
      gateThreshold:
        state.microphoneMode === 'push-to-talk' || state.gateThresholdDb <= GATE_THRESHOLD_MIN_DB
          ? 0
          : dbToAmplitude(state.gateThresholdDb),
      noiseMode: resolveNoiseMode(state.noiseMode, state.autoNoiseRelieved)
    };
  }
  private captureFailed() {
    if (!this.current) return;
    // Retire before mutating reactive inputs; a synchronous watcher cannot reopen capture.
    void this.fallback();
    state.muted = true;
    state.pushToTalkActive = false;
    state.pushToTalkPressId = undefined;
    state.micMutedBeforeOutputMute = true;
  }
  private showLevel(enabled: boolean) {
    if (!enabled) this.lastMutedSequence = this.media?.sequence ?? 0;
    const fresh = enabled && this.media && this.media.sequence > this.lastMutedSequence;
    setParticipantSpeaking(state.self, !!fresh && !!this.media?.localSpeaking);
    useRoomDeviceUiStore().micLevelDb = amplitudeToDb(fresh ? (this.media?.localLevel ?? 0) : 0);
  }
  private setMic(enabled: boolean) {
    const pressId = enabled && state.microphoneMode === 'push-to-talk' ? state.pushToTalkPressId : undefined;
    this.showLevel(enabled && this.pendingMic === undefined && this.mic === true);
    if (this.pendingMic !== undefined) {
      if (this.pendingMic && !enabled) this.captureFailed();
      return;
    }
    if (
      (this.mic === enabled && this.micPressId === pressId) ||
      (pressId !== undefined && pressId === this.releasedPressId)
    )
      return;
    this.pendingMic = enabled;
    void this.command('owner-mic', {
      enabled,
      inputDevice: null,
      ...(pressId !== undefined && { pressId })
    })
      .then((receipt) => {
        if (!this.current) return;
        if (receipt.enabled !== enabled && !receipt.pttReleased) throw Error('Private mic change refused');
        this.pendingMic = undefined;
        this.mic = receipt.enabled;
        this.micPressId = receipt.pttReleased ? undefined : pressId;
        if (receipt.pttReleased) this.releasedPressId = pressId;
        this.sync();
      })
      .catch(() => this.captureFailed());
  }
  sync() {
    if (session === this && !this.stopped && !this.current) {
      resetNativePrivateCall();
      return;
    }
    const grant = this.binding;
    if (!this.current || !grant) return;
    if (
      !compatible(this.candidate) ||
      (privateMediaSources.value.includes('camera') && !!state.cameraDeviceId && state.cameraDeviceId !== 'default') ||
      resolveNoiseMode(state.noiseMode, state.autoNoiseRelieved) !== this.initialNoise ||
      !state.serverPeerIds.has(grant.peer) ||
      !state.serverPeerSyncReady
    ) {
      void this.fallback();
      return;
    }
    const remote = this.media?.peers.find((p) => p.identity === grant.peer);
    if (
      remote?.tracks.some((t) => t.kind === 'video' || t.source === 'screen_share_audio') ||
      (this.mixedUnavailable && [...state.peers.values()].some((p) => !p.isLocal && (p.camera || p.screen)))
    ) {
      void this.fallback();
      return;
    }
    if (!this.armed || !this.agreed) return;
    if (this.mediaOpen) {
      const screen = state.viewedScreenPeerId === grant.peer;
      const gain =
        !screen || state.outputMuted || state.screenMuted
          ? 0
          : Math.max(0, Math.min(2, (state.screenVolume * getStoredMasterVolume()) / 100));
      const settings = { screen, gain };
      const serialized = JSON.stringify(settings);
      if (this.outputIntent !== serialized) {
        this.outputIntent = serialized;
        void this.command('private-media-output', settings).catch(() => this.fallback());
      }
    }
    const peer = state.peers.get(grant.peer);
    const pref = getParticipantAudioPreference(getParticipantAudioPreferenceKey(peer?.accountUserId ?? '', grant.peer));
    const tracks =
      remote?.tracks
        .filter((t) => t.available && !t.muted && t.source === 'microphone' && !pref.muted)
        .map((t) => t.sid) ?? [];
    const output = {
      tracks,
      volumes: Object.fromEntries(tracks.map((sid) => [sid, pref.volume])),
      masterVolume: getStoredMasterVolume() / 100,
      muted: state.outputMuted
    };
    this.playout.expect(
      tracks.length > 0 && !output.muted && pref.volume > 0 && output.masterVolume > 0,
      !!remote?.speaking,
      tracks.length
    );
    const settings = this.processing();
    const outputKey = JSON.stringify(output),
      processingKey = JSON.stringify(settings);
    if (this.cachedOutput !== outputKey) {
      this.cachedOutput = outputKey;
      void this.candidate.bridge.update({ callId: grant.generation, ...output }).then(
        (r) => {
          if (!r.ok) void this.fallback();
        },
        () => this.fallback()
      );
    }
    if (this.cachedProcessing !== processingKey || this.updatingProcessing) {
      if (this.mic === true || this.pendingMic !== undefined) {
        this.setMic(false);
        return;
      }
      if (!this.updatingProcessing) {
        this.updatingProcessing = true;
        void this.command('owner-processing', settings)
          .then((receipt) => {
            if (!this.current) return;
            if (!receipt.applied) throw Error('Private processing refused');
            this.updatingProcessing = false;
            this.cachedProcessing = processingKey;
            this.sync();
          })
          .catch(() => this.captureFailed());
      }
      return;
    }
    this.setMic(
      (!this.candidate.mixed || this.playoutQualified) &&
        !state.muted &&
        !state.outputMuted &&
        !state.self?.serverMuted &&
        (state.microphoneMode !== 'push-to-talk' || state.pushToTalkActive)
    );
    if (peer) setParticipantSpeaking(peer, !state.outputMuted && tracks.length > 0 && !!remote?.speaking);
  }

  private stopHelper(): Promise<void> {
    if (!this.started || !this.binding) return Promise.resolve();
    const bridge = this.candidate.bridge,
      callId = this.binding.generation;
    this.ended ??= recordNativeCaptureCutoff(() => bridge.stop({ callId })).then((ok) => {
      if (!ok) throw Error('Private call cutoff unconfirmed');
    });
    return this.ended;
  }
  private retire() {
    if (!this.stopped && state.callId === this.callId) {
      this.showLevel(false);
      for (const participant of state.peers.values()) setParticipantSpeaking(participant, false);
      if (state.callE2ee?.phase === 'secured') state.callE2ee = { phase: 'agreeing', code: null, failure: null };
    }
    this.stopped = true;
    privateMediaSources.value = [];
    this.lifetime.abort();
    this.playout.stop();
    if (this.binding) endOwnerPlayout(this.binding.generation);
    this.detach?.();
    this.unwatch?.();
    if (nativeReceiveRoute.settingsChanged === this.settingsChanged) delete nativeReceiveRoute.settingsChanged;
    const stopped = this.stopHelper();
    if (this.reserved) {
      this.reserved = false;
      releaseNativeCapture();
    }
    return stopped;
  }
  reset() {
    void this.retire().catch(() => {});
  }
  fallback(): Promise<boolean> {
    if (!this.switching && this.current) this.switching = this.restore();
    return this.switching ?? Promise.resolve(false);
  }
  private async restore() {
    try {
      await this.retire();
      await this.initial?.catch(() => {});
      if (session !== this) return false;
      if (!this.binding && !this.safeRefusal) throw Error('Private admission unresolved');
      const binding = this.binding;
      const fresh = binding
        ? await this.runHandoff(() => this.candidate.api.browser(this.callId, this.token, binding.generation), {
            privateSeat: 'rotate'
          })
        : undefined;
      if (session !== this) return false;
      if (this.binding && (!fresh || !fresh.seatToken || fresh.seatToken === this.token))
        throw Error('Missing rotated browser seat');
      if (
        fresh &&
        (fresh.roomId !== this.roomId || fresh.peerId === this.local || !/^c-[a-f0-9]{32}$/.test(fresh.peerId))
      )
        throw Error('Invalid browser handoff');
      const connected = await this.runHandoff(() => this.browser(fresh), fresh ? { privateSeat: 'adopt' } : undefined);
      if (session !== this) return false;
      if (!connected) throw Error('Private browser admission failed');
      session = undefined;
      return true;
    } catch {
      if (session === this) {
        session = undefined;
        this.failed();
      }
      return false;
    }
  }
}
