import type { PrivateCallBootstrap, PrivateCallBrowser } from '@voiceroom/shared/contracts/rings';
import type { CallE2eeState } from './core/types';
import type { OwnerMediaSnapshot } from './desktop-capabilities';
import type { NativeVoiceMediaSource } from '@voiceroom/shared/contracts/admission';
import type { NoiseMode } from './core/config';
import type { PrivateMediaIntent } from './media/private-media-profiles';
import type { CueSet } from './media/cue-files';

export type PrivateAdmission = PrivateCallBootstrap;
export type PrivateSeat = PrivateCallBrowser['voiceAdmission'];
export type PrivateMediaCue =
  | 'peer-join'
  | 'peer-leave'
  | 'mic-mute'
  | 'mic-unmute'
  | 'output-mute'
  | 'output-unmute'
  | 'stream-start'
  | 'stream-stop'
  | 'stream-viewer-join'
  | 'stream-viewer-leave';
export interface PrivateCallApi {
  bootstrap(callId: string, seatToken: string, operationId: string, mixed?: 1): Promise<PrivateAdmission>;
  activate(callId: string, seatToken: string, generation: string): Promise<{ ok: true }>;
  browser(callId: string, seatToken: string, generation: string): Promise<PrivateSeat>;
}

interface PrivateCommands {
  'private-media-cue': [{ cue: PrivateMediaCue; volume: number; set?: CueSet }, { handled: boolean }];
  'private-media-open': [
    PrivateMediaIntent,
    (
      | { ok: true; sources: NativeVoiceMediaSource[]; screenProfileId?: string }
      | { ok: false; code: 'cancelled' | 'unsupported-profile' }
    )
  ];
  'private-media-stop': [Record<string, never>, { ok: true }];
  'private-media-output': [{ screen: boolean; gain: number }, { ok: true }];
  'private-status': [Record<string, never>, CallE2eeState];
  'owner-snapshot': [Record<string, never>, OwnerMediaSnapshot];
  'owner-arm': [Record<string, never>, { armed: true }];
  'owner-mic': [{ enabled: boolean; inputDevice: null; pressId?: number }, { enabled: boolean; pttReleased?: true }];
  'owner-processing': [{ gain: number; gateThreshold: number; noiseMode: NoiseMode }, { applied: true }];
}
export interface PrivateBridge {
  startPrivate(input: {
    callId: string;
    role: 'initiator' | 'responder';
    seatToken?: string;
    localPeer: string;
    peer: string;
    room: string;
    generation: string;
    url: string;
    token: string;
    tracks: string[];
    muted: true;
  }): Promise<{ ok: true } | { ok: false; code: string }>;
  privateCommand<K extends keyof PrivateCommands>(input: {
    callId: string;
    generation: string;
    command: K;
    payload: PrivateCommands[K][0];
  }): Promise<PrivateCommands[K][1]>;
}
export type { PrivateCommands };
