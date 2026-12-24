import type {
  LiveKitAdmission,
  NativeVoiceAdmission,
  NativeVoiceAdmissionBody,
  NativeVoiceMediaRequest,
  NativeVoiceMediaLeaseRequest,
  NativeVoiceMediaAdmission,
  NativeVoiceMediaAcknowledgement,
  NativeVoiceOwnerRequest,
  NativeVoiceOwnerLeaseRequest,
  NativeVoiceOwnerRawVideoRequest,
  NativeVoiceOwnerStatusRequest,
  NativeVoiceOwnerAdmission,
  NativeVoiceOwnerAcknowledgement,
  NativeVoiceOwnerStatus,
  NativeVoiceRenewal,
  NativeVoiceRenewalBody
} from '@voiceroom/shared/contracts/admission';
import type { ErrorCode } from '@voiceroom/shared/contracts/errors';
import type { ClientCommands, MediaGrant, ServerEvent } from '@voiceroom/shared/contracts/realtime';
import type { PrivateCallApi } from './native-private-api';
import type { PeerSession, RoomLifecycleSummary } from './core/types';

export type LiveKitCredentials = LiveKitAdmission & { urls: string[] };

export type RunNativeHandoff = <T>(
  action: () => Promise<T>,
  options?: { privateSeat: 'rotate' | 'adopt' }
) => Promise<T>;

export interface CallTransportFailure {
  code: ErrorCode | '';
  status: number;
  message: string;
}

export type CallRealtimeEvent =
  | Extract<
      ServerEvent,
      {
        type:
          | 'pong'
          | 'room.snapshot'
          | 'room.not_found'
          | 'room.kicked'
          | 'room.banned'
          | 'room.left'
          | 'room.peer.joined'
          | 'room.peer.left'
          | 'room.peer.updated'
          | 'room.companions.updated'
          | 'room.media_owners.updated'
          | 'room.native_voice.updated'
          | 'room.voice.quality'
          | 'room.full'
          | 'server.full'
          | 'room.updated'
          | 'room.deleted';
      }
    >
  | { type: 'error'; payload: { code: ErrorCode | ''; message: string | undefined } };

type Member = PeerSession & { roomId: string };

export interface CallTransport {
  privateCall?: PrivateCallApi;
  roomStatus(
    roomId: string
  ): Promise<Pick<RoomLifecycleSummary, 'name' | 'avatarUrl' | 'isStatic' | 'mediaRegion' | 'mediaRevision'> | null>;
  waitForPrivateVoiceJoin?: (callId: string, seatToken: string, signal: AbortSignal) => Promise<void>;
  requestLiveKitToken(input: Member & { name: string }, callId?: string): Promise<LiveKitCredentials>;
  requestNativeVoiceAdmission?: (input: NativeVoiceAdmissionBody) => Promise<NativeVoiceAdmission>;
  renewNativeVoiceLease?: (input: NativeVoiceRenewalBody, signal: AbortSignal) => Promise<NativeVoiceRenewal>;
  nativeOwner?: {
    rawVideo?(input: NativeVoiceOwnerRawVideoRequest): Promise<NativeVoiceOwnerAcknowledgement>;
    media?: {
      admit(input: NativeVoiceMediaRequest): Promise<NativeVoiceMediaAdmission>;
      lease(
        action: 'activate' | 'renew' | 'retire',
        input: NativeVoiceMediaLeaseRequest
      ): Promise<NativeVoiceMediaAcknowledgement>;
    };
    admit(input: NativeVoiceOwnerRequest): Promise<NativeVoiceOwnerAdmission>;
    status(input: NativeVoiceOwnerStatusRequest): Promise<NativeVoiceOwnerStatus>;
    lease(
      action: 'activate' | 'renew' | 'legacy',
      input: NativeVoiceOwnerLeaseRequest
    ): Promise<NativeVoiceOwnerAcknowledgement>;
  };
  failure(error: unknown): CallTransportFailure | null;
  realtime: {
    ensureConnected(): void;
    isConnected(): boolean;
    getConnectionEpoch(): number;
    onStateChange(listener: (connected: boolean, epoch: number) => void): () => void;
    subscribeRoom(roomId: string, handler: (event: CallRealtimeEvent) => void): () => void;
    join(input: Member & { name: string; explicit?: boolean }, callId?: string): void;
    leave(input: ClientCommands['room.leave']): void;
    updatePeer(input: Member & { patch: Record<string, unknown> }): void;
    reportPoll(input: ClientCommands['room.voice.report']): void;
    requestMediaGrant(input: ClientCommands['room.media.request']): Promise<MediaGrant | null>;
    requestResync(recoveryEpoch: number, appEpoch: number): boolean;
    setResyncFailureHandler(handler: ((input: { code: string }) => void) | null): void;
  };
}
