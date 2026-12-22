import type { PrivateBridge } from './native-private-api';
import type { NativeVoiceFailureReason, NativeVoicePreference } from '@voiceroom/shared/contracts/admission';
import type { HotkeyBinding } from '@voiceroom/ui-kit/hotkey';
import type { NoiseMode } from './core/config';
import type { CallE2eeState, DesktopCaptureSource, DesktopPickerSelection } from './core/types';

export interface NativeVoiceStats {
  jitterBufferDelaySeconds: number;
  jitterBufferEmittedCount: number;
  concealedSamples: number;
  silentConcealedSamples?: number;
  concealmentEvents: number;
  totalSamplesReceived?: number;
  packetsLost: number;
  packetsReceived?: number;
  /** Requested tracks the helper is still subscribing again. Absent from older Desktops. */
  recoveringTracks?: number;
  rttSeconds: number | null;
  at: number;
}

export interface OwnerMediaSnapshot {
  generation: string;
  sequence: number;
  localSpeaking?: boolean;
  localLevel?: number;
  peers: Array<{
    identity: string;
    speaking: boolean;
    tracks: Array<{
      sid: string;
      kind: 'audio' | 'video';
      source: 'camera' | 'microphone' | 'screen_share' | 'screen_share_audio' | 'unknown';
      muted: boolean;
      available: boolean;
      subscribed: boolean;
    }>;
  }>;
}

export type NativeVoiceEvent = { callId: string } & (
  | ({ kind: 'owner-media' } & OwnerMediaSnapshot)
  | ({ kind: 'private-status' } & CallE2eeState)
  | { kind: 'media-ready' }
  | { kind: 'transport'; state: 'connected' | 'reconnecting' | 'disconnected' }
  | {
      kind: 'device';
      outputDeviceId: string | null;
      effectiveOutputDeviceId: string | null;
      muted: boolean;
      defaultOutputDeviceId?: string | null;
      fallback?: 'selected-output-unavailable' | null;
    }
  | ({ kind: 'stats' } & NativeVoiceStats)
  | { kind: 'fault'; code: string }
  | { kind: 'stopped' }
);

type NativeVoiceResult = { ok: true } | { ok: false; code: string };

type OwnerCall = { callId: string; leaseId: string };
export type NativeRawVideoProfile = {
  source: 'camera' | 'screen';
  width: number;
  height: number;
  maxBitrate: number;
  maxFramerate: number;
};
export type NativeRawVideoCommand =
  | { command: 'owner-raw-video-add'; payload: NativeRawVideoProfile }
  | { command: 'owner-raw-video-remove' | 'owner-raw-video-demand'; payload: { sid: string } }
  | {
      command: 'owner-raw-video-frame';
      payload: {
        sid: string;
        sequence: number;
        timestampUs: number;
        width: number;
        height: number;
        bytes: Uint8Array;
      };
    };
export interface NativeOwnerCommands {
  ownerRawVideo?(
    input: OwnerCall & { generation: string } & NativeRawVideoCommand
  ): Promise<
    { ok: true; sid?: string; removed?: true; accepted?: true; needed?: boolean } | { ok: false; code: string }
  >;
  pushOwnerPlayout?(
    input: OwnerCall & { generation: string; sequence: number; pcm: Int16Array }
  ): Promise<NativeVoiceResult>;
  startOwner(
    input: Parameters<NativeVoiceBridge['start']>[0] &
      OwnerCall & {
        identity: string;
        room: string;
        generation: string;
        expiresAt: number;
      }
  ): Promise<{ ok: true; rawVideoVersion?: 1; rawVideoDemandVersion?: 1 } | { ok: false; code: string }>;
  listOwnerInputs(input: OwnerCall): Promise<Array<{ id: string; name: string; isDefault: boolean }>>;
  setOwnerProcessing(
    input: OwnerCall & { gain: number; gateThreshold: number; noiseMode?: NoiseMode }
  ): Promise<NativeVoiceResult>;
  armOwner(input: OwnerCall & { expiresAt: number }): Promise<NativeVoiceResult>;
  setOwnerMic(
    input: OwnerCall & { enabled: boolean; inputDeviceId: string | null; pressId?: number }
  ): Promise<{ ok: true; pttReleased?: true } | { ok: false; code: string }>;
  renewOwner(input: OwnerCall & { expiresAt: number }): Promise<NativeVoiceResult>;
  readOwnerMedia(input: OwnerCall): Promise<OwnerMediaSnapshot>;
}

export interface NativeVoiceBridge extends Partial<NativeOwnerCommands>, Partial<PrivateBridge> {
  awaitCaptureCutoff?(): Promise<boolean>;
  getCapability(): Promise<{
    available: boolean;
    protocol: { major: 1; minor: number };
    reason?: string;
    ownerVersion?: 2;
    rawVideoVersion?: 1;
    privateVersion?: 1;
    privateMediaVersion?: 1 | 2;
    ownerAudio?: {
      profile: 'webrtc-apm';
      noiseModes?: readonly NoiseMode[];
      maxGain?: number;
      browserPlayoutVersion?: 1;
    };
  }>;
  listOutputs(): Promise<Array<{ id: string; name: string; isDefault: boolean }>>;
  start(input: {
    callId: string;
    url: string;
    token: string;
    tracks: string[];
    outputDeviceId: string | null;
    muted: boolean;
    volumes?: Record<string, number>;
    masterVolume?: number;
  }): Promise<NativeVoiceResult>;
  update(input: {
    callId: string;
    tracks?: string[];
    muted?: boolean;
    outputDeviceId?: string | null;
    volumes?: Record<string, number>;
    masterVolume?: number;
  }): Promise<NativeVoiceResult>;
  stop(input: { callId: string }): Promise<void>;
  stopWithReason?(input: { callId: string; reason: NativeVoiceFailureReason }): Promise<void>;
  onEvent(handler: (event: NativeVoiceEvent) => void): () => void;
}

// Events from the desktop app's stream-audio helper. Desktop 1.4.4+ restarts a
// crashed helper under the same session ('restarting') and sends 'exit' only when
// it gives up.
interface DesktopAudioFormatEvent {
  event: 'format' | 'error' | 'warning' | 'started' | 'stopped' | 'log' | 'restarting' | 'exit';
  message?: string;
  channels?: number;
  sampleRate?: number;
  attempt?: number;
  delayMs?: number;
  code?: number | null;
  signal?: string | null;
}

export interface DesktopCapabilities {
  nativeVoice?: NativeVoiceBridge | undefined;
  nativeVoicePreference?: NativeVoicePreference | undefined;
  capture?:
    | {
        applyProfile?: (options: { fpsId?: string; qualityId?: string }) => Promise<{
          fpsId?: string;
          maxHeight?: number;
          maxWidth?: number;
          ok: boolean;
          qualityId?: string;
          reason?: string;
        }>;
        openPicker?: (options: {
          fpsId?: string;
          qualityId?: string;
          streamAudioEnabled?: boolean;
        }) => Promise<DesktopPickerSelection | null>;
        getSources?: () => Promise<DesktopCaptureSource[]>;
        selectSource?: (
          sourceId: string,
          options: { allowEchoFallback?: boolean; enabled?: boolean; mode?: string },
          captureOptions?: { fpsId?: string; qualityId?: string }
        ) => Promise<void>;
      }
    | undefined;
  captureStats?:
    | (() => {
        framesDroppedBackpressure?: number;
        framesDroppedCreate?: number;
        framesReceived?: number;
        framesWritten?: number;
        pixelFormat?: 'NV12' | 'BGRX';
        relay?: {
          framesDroppedBackpressure?: number;
          framesInFlight?: number;
          framesParsed?: number;
          framesPosted?: number;
          helperPausedMs?: number;
          pipeline?: {
            seq: number;
            backend: 'wgc' | 'dxgi';
            acquired: number;
            acquireAttempts?: number;
            acquireEmpty?: number;
            callbackArrivals?: number;
            maxLockWaitUs?: number;
            pacingSkips: number;
            pausedSkips: number;
            written: number;
            accumulated?: number;
            sumMapUs: number;
            sumWriteUs: number;
            maxGapUs: number;
            maxMapUs: number;
            maxWriteUs: number;
          };
          restarts?: number;
        } | null;
        sessionId?: string;
      })
    | undefined;
  audio?:
    | {
        startSafeSystem: (options: { mode: string }) => Promise<{ sessionId: string }>;
        stop: (sessionId: string) => Promise<void>;
        onData: (callback: (payload: { sessionId: string; chunk: Uint8Array | ArrayBuffer }) => void) => () => void;
        onEvent: (callback: (payload: { sessionId: string; event: DesktopAudioFormatEvent }) => void) => () => void;
      }
    | undefined;
  hotkeys?:
    | {
        configure: (payload: {
          active: boolean;
          configurationId: number;
          bindings: Partial<Record<'mic-mute' | 'output-mute' | 'push-to-talk', HotkeyBinding | null>>;
        }) => Promise<{
          active: boolean;
          backend: 'native' | 'electron-fallback' | 'none';
          configurationId?: number;
          failed: Array<{ action: 'mic-mute' | 'output-mute' | 'push-to-talk'; reason: string }>;
          registered: Array<'mic-mute' | 'output-mute' | 'push-to-talk'>;
          unsupported: Array<'mic-mute' | 'output-mute' | 'push-to-talk'>;
        }>;
        onAction: (
          callback: (payload: {
            action: 'mic-mute' | 'output-mute' | 'push-to-talk';
            configurationId?: number;
            phase: 'pressed' | 'released';
            pressId?: number;
          }) => void
        ) => () => void;
        onStatus: (
          callback: (result: {
            active: boolean;
            backend: 'native' | 'electron-fallback' | 'none';
            configurationId?: number;
            failed: Array<{ action: 'mic-mute' | 'output-mute' | 'push-to-talk'; reason: string }>;
            registered: Array<'mic-mute' | 'output-mute' | 'push-to-talk'>;
            unsupported: Array<'mic-mute' | 'output-mute' | 'push-to-talk'>;
          }) => void
        ) => () => void;
        setSuspended: (suspended: boolean) => Promise<boolean>;
      }
    | undefined;
  runtime?:
    | {
        isDesktop?: boolean;
        platform?: string;
        version?: string;
      }
    | undefined;
  window?:
    | {
        setFullscreen: (fullscreen: boolean) => Promise<boolean>;
      }
    | undefined;
  load?: { read(): Promise<unknown> } | undefined;
}
