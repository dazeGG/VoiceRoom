import {
  PrivateCallBootstrapBody,
  PrivateCallBootstrap,
  PrivateCallOwnerBody,
  PrivateCallBrowser
} from '@voiceroom/shared/contracts/rings';
import { Done as PrivateCallActivated } from '@voiceroom/shared/contracts/http';
import {
  LiveKitAdmission,
  LiveKitTokenBody,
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
import { api, ApiError } from '@/api/client';
import { fetchCallVoiceToken } from '@/api/call-rings';
import { ERROR_TEXTS } from '@/api/error-texts';
import { fetchRoomStatus } from '@/api/rooms';
import { preloadRuntimeConfig, resolveLiveKitUrls } from '@/platform/runtime-config';
import type { CallTransport, CallRealtimeEvent, LiveKitCredentials } from '@voiceroom/call/engine/transport';
import { getInstalledCallPorts } from '@voiceroom/call/engine/ports';

async function requestLiveKitToken(
  input: { name: string; peerId: string; roomId: string; sessionToken: string },
  callId?: string
): Promise<LiveKitCredentials> {
  // The address list comes from a second request; it goes out beside the token, not after it.
  preloadRuntimeConfig();
  const signal = AbortSignal.timeout(10_000);
  const pending = callId
    ? waitForCallVoiceJoin(callId, input.sessionToken, signal).then(() =>
        fetchCallVoiceToken(callId, input.sessionToken, signal)
      )
    : api.post('/api/livekit-token', LiveKitAdmission, input, { bodySchema: LiveKitTokenBody, signal });
  const admission = await pending.catch((error: unknown) => {
    if (signal.aborted) throw new ApiError(ERROR_TEXTS.unavailable, 0, { code: 'unavailable' });
    throw error;
  });
  return { ...admission, urls: await resolveLiveKitUrls(admission.url) };
}

import { getAppRealtime, type RealtimeEvent } from '@/api/realtime';
import { errorText } from '@/api/error-texts';
import {
  ensureAppRealtimeConnected,
  isMediaRequestError,
  joinVoiceRoom,
  leaveVoiceRoom,
  reportVoicePoll,
  requestActiveVoiceResync,
  requestMediaGrant,
  setActiveVoiceResyncFailureHandler,
  subscribeRoomVoice,
  updateVoicePeer,
  waitForCallVoiceJoin
} from '@/entities/room/room-realtime';

export function mapWebCallEvent(event: RealtimeEvent): CallRealtimeEvent | undefined {
  switch (event.type) {
    case 'error':
      if (isMediaRequestError(event.payload.id)) return;
      return {
        type: 'error',
        payload: { code: event.payload.code, message: errorText(event.payload.code) ?? undefined }
      };
    case 'pong':
    case 'room.snapshot':
    case 'room.not_found':
    case 'room.kicked':
    case 'room.banned':
    case 'room.left':
    case 'room.peer.joined':
    case 'room.peer.left':
    case 'room.peer.updated':
    case 'room.companions.updated':
    case 'room.media_owners.updated':
    case 'room.native_voice.updated':
    case 'room.voice.quality':
    case 'room.full':
    case 'server.full':
    case 'room.updated':
    case 'room.deleted':
      return event;
    default:
      return undefined;
  }
}

export const webCallTransport: CallTransport = {
  roomStatus: fetchRoomStatus,
  requestLiveKitToken,
  waitForPrivateVoiceJoin: (callId, seatToken, signal) => waitForCallVoiceJoin(callId, seatToken, signal),
  requestNativeVoiceAdmission: (input) =>
    api.post('/api/native-voice/admission', NativeVoiceAdmission, input, {
      bodySchema: NativeVoiceAdmissionBody,
      signal: AbortSignal.timeout(10_000)
    }),
  renewNativeVoiceLease: (input, signal) =>
    api.post('/api/native-voice/renewal', NativeVoiceRenewal, input, {
      bodySchema: NativeVoiceRenewalBody,
      signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)])
    }),
  privateCall: {
    async bootstrap(callId, seatToken, operationId, mixed) {
      const signal = AbortSignal.timeout(10000);
      await waitForCallVoiceJoin(callId, seatToken, signal, true);
      return api.post(
        `/api/call-rings/${encodeURIComponent(callId)}/native-voice`,
        PrivateCallBootstrap,
        { seatToken, e2ee: 1, optIn: true, operationId, ...(mixed && { mixed }) },
        { bodySchema: PrivateCallBootstrapBody, signal }
      );
    },
    activate(callId, seatToken, generation) {
      return api.post(
        `/api/call-rings/${encodeURIComponent(callId)}/native-voice/activate`,
        PrivateCallActivated,
        { seatToken, e2ee: 1, generation },
        { bodySchema: PrivateCallOwnerBody, signal: AbortSignal.timeout(10000) }
      );
    },
    async browser(callId, seatToken, generation) {
      const signal = AbortSignal.timeout(10_000);
      try {
        const answer = await api.post(
          `/api/call-rings/${encodeURIComponent(callId)}/native-voice/browser`,
          PrivateCallBrowser,
          { seatToken, e2ee: 1, generation },
          { bodySchema: PrivateCallOwnerBody, signal }
        );
        return answer.voiceAdmission;
      } catch (error) {
        // The server can commit rotation before the browser reads its receipt.
        // The same old proof can retrieve the replacement seat via this route.
        if (
          signal.aborted ||
          (error instanceof DOMException && error.name === 'TimeoutError') ||
          (error instanceof ApiError && error.status >= 200 && error.status < 300)
        )
          throw new ApiError(ERROR_TEXTS.unavailable, 0, { code: 'unavailable' });
        throw error;
      }
    }
  },
  nativeOwner: {
    rawVideo: (input) =>
      api.post('/api/native-voice/owner/raw-video', NativeVoiceOwnerAcknowledgement, input, {
        bodySchema: NativeVoiceOwnerRawVideoRequest,
        signal: AbortSignal.timeout(10_000)
      }),
    media: {
      admit: (input) =>
        api.post('/api/native-voice/owner/media', NativeVoiceMediaAdmission, input, {
          bodySchema: NativeVoiceMediaRequest,
          signal: AbortSignal.timeout(10_000)
        }),
      lease: (action, input) =>
        api.post(`/api/native-voice/owner/media/${action}`, NativeVoiceMediaAcknowledgement, input, {
          bodySchema: NativeVoiceMediaLeaseRequest,
          signal: AbortSignal.timeout(10_000)
        })
    },
    admit: (input) =>
      api.post('/api/native-voice/owner', NativeVoiceOwnerAdmission, input, {
        bodySchema: NativeVoiceOwnerRequest,
        signal: AbortSignal.timeout(10_000)
      }),
    status: (input) =>
      api.post('/api/native-voice/owner/status', NativeVoiceOwnerStatus, input, {
        bodySchema: NativeVoiceOwnerStatusRequest,
        signal: AbortSignal.timeout(10_000)
      }),
    lease: (action, input) =>
      api.post(`/api/native-voice/owner/${action}`, NativeVoiceOwnerAcknowledgement, input, {
        bodySchema: NativeVoiceOwnerLeaseRequest,
        signal: AbortSignal.timeout(10_000)
      })
  },
  failure: (error) =>
    error instanceof ApiError ? { code: error.code, status: error.status, message: error.message } : null,
  realtime: {
    ensureConnected: (...args) => ensureAppRealtimeConnected(...args),
    isConnected: () => getAppRealtime().isConnected(),
    getConnectionEpoch: () => getAppRealtime().getConnectionEpoch(),
    onStateChange: (handler) => getAppRealtime().onStateChange(handler),
    subscribeRoom: (roomId, handler) =>
      subscribeRoomVoice(roomId, (event) => {
        const mapped = mapWebCallEvent(event);
        if (mapped) handler(mapped);
      }),
    join: (input, callId) => joinVoiceRoom(input, callId, getInstalledCallPorts()?.identity.current().kind === 'guest'),
    leave: (...args) => leaveVoiceRoom(...args),
    updatePeer: (...args) => updateVoicePeer(...args),
    reportPoll: (...args) => reportVoicePoll(...args),
    requestMediaGrant: (input) => requestMediaGrant(input),
    requestResync: (...args) => requestActiveVoiceResync(...args),
    setResyncFailureHandler: (...args) => setActiveVoiceResyncFailureHandler(...args)
  }
};
