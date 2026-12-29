import type { RemoteParticipant } from 'livekit-client';
import type { HatId } from '@voiceroom/shared/contracts/hats';
import type { PublicPeer } from '@voiceroom/shared/contracts/rooms';
import type { VoiceMeter } from '../media/meters';

/** A peer as the server sends it, any field but `id` possibly left out, plus client-only flags. */
export type PeerInfo = Pick<PublicPeer, 'id'> &
  Partial<Omit<PublicPeer, 'id' | 'viewedScreenPeerId'>> & {
    viewedScreenPeerId?: string | undefined;
    screenAuthoritative?: boolean;
    isLocal?: boolean;
  };

/** What the speaking rings read from a voice: its waveform, sample by sample. */
export type MeterAnalyser = {
  readonly frequencyBinCount: number;
  getByteTimeDomainData(array: Uint8Array<ArrayBuffer>): void;
};

export interface Participant {
  accountUserId: string;
  analyser: MeterAnalyser | null;
  audioElements: Map<string, HTMLAudioElement>;
  avatarAccent: string;
  avatarColorKey: string;
  avatarUrl: string;
  /** A camera track is published; `cameraStream` is set once it is received. */
  camera: boolean;
  cameraStream: MediaStream | null;
  deafened: boolean;
  /** The New Year hat on the avatar; the server sends none outside the season. */
  hat: HatId | null;
  /** True for a moment after this person joined the call while I was in it (and after I joined): the hat drops once. */
  hatDrop: boolean;
  id: string;
  isLocal: boolean;
  joinedAt: number;
  livekitParticipant: RemoteParticipant | null;
  livekitMediaParticipant?: RemoteParticipant | null;
  connectionQuality: string;
  /** The speaking detector (or analyser) on this participant's voice, see media/meters. */
  meter: VoiceMeter | null;
  meterData: Uint8Array<ArrayBuffer> | null;
  muted: boolean;
  /** 1 January 2027 00:00 in this person's time zone, epoch ms; null when unknown (see PublicPeer). */
  newYearAt: number | null;
  speaking: boolean;
  /** What the detector last heard, before mute, deafen and push-to-talk rules. */
  voiceDetected: boolean;
  /** Meter-loop bookkeeping: while `now` is under this, the ring stays lit. */
  speakingHoldUntil: number;
  statusLabel: string;
  name: string;
  micReceiver: RTCRtpReceiver | null;
  screen: boolean;
  screenAuthoritative: boolean | null;
  screenAudio: boolean;
  screenProfileId: string;
  screenStream: MediaStream | null;
  screenStreamId: string;
  /** Muted by the room owner; the participant cannot lift it themselves. */
  serverMuted: boolean;
  stream: MediaStream | null;
  viewedScreenPeerId: string;
  voiceIssue: string;
}
