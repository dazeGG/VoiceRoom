import { URL } from 'node:url';
import { createHmac } from 'node:crypto';
import { AccessToken } from 'livekit-server-sdk';
import { normalizeLiveKitServerUrl } from '@voiceroom/shared/runtime-config';
import {
  isLiveKitOnlyIdentity,
  isReservedPeerId,
  isUuid,
  nativeVoiceIdentity,
  nativeVoiceOwnerIdentity,
  nativeVoiceMediaIdentity,
  normalizePeerId
} from '@voiceroom/shared/validation';
import type { RoomSurface } from '../rooms/room-surface.policy.ts';
import type { CompanionCredential, CredentialIssue, CredentialBoundaryService } from './credential-boundary.service.ts';
import type { GatePrincipal } from './gate-principal.ts';
import type { LiveKitTarget, RoomMediaAssignment } from './livekit-config.ts';
import { liveKitPublishSources } from './livekit-publish.policy.ts';
import {
  DEFAULT_ROOM_PREFIX,
  getLiveKitRoomName,
  NATIVE_VOICE_LEASE_ATTRIBUTE,
  NATIVE_VOICE_OWNER_ATTRIBUTE
} from './livekit-token-binding.mts';

// Cover the SFU's five-minute refresh interval even before its first refresh arrives.
const SLIDING_COMPANION_TOKEN_TTL_SECONDS = 600;

export type LiveKitAdmission = {
  gateCredentialId: string;
  room: string;
  token: string;
  ttlSeconds: number;
  url: string;
};

export type AdmissionIssue =
  | { status: 'issued'; admission: LiveKitAdmission }
  | { status: Exclude<CredentialIssue['status'], 'issued'>; admission: null };

function createLiveKitCredentialProvider({
  apiKey,
  apiSecret,
  boundary,
  gateUrl,
  resolveTarget,
  roomPrefix = DEFAULT_ROOM_PREFIX,
  tokenTtlSeconds = 6 * 60 * 60
}: {
  apiKey?: string;
  apiSecret?: string;
  boundary: {
    signMediaCredential?: CredentialBoundaryService['signMediaCredential'];
    signPrivateCallCredential?: CredentialBoundaryService['signPrivateCallCredential'];
    signOwnerCredential?: CredentialBoundaryService['signOwnerCredential'];
    issueCredential(input: {
      roomId: string;
      peerId: string;
      principal: GatePrincipal;
      companion?: CompanionCredential | undefined;
      call?: true | undefined;
      ownerCompatible?: true | undefined;
      mixedCompatible?: true | undefined;
    }): Promise<CredentialIssue>;
  };
  roomPrefix?: string | undefined;
  gateUrl?: string;
  resolveTarget?: ((roomId: string) => Promise<LiveKitTarget>) | undefined;
  tokenTtlSeconds?: unknown;
}) {
  const credentials = boundary;
  const ttlSeconds = Math.max(60, Number(tokenTtlSeconds) || 6 * 60 * 60);

  async function issueAdmission({
    roomId,
    livekitRoom,
    peerId,
    name = '',
    principal,
    surface = 'main',
    canPublishMicrophone = true,
    canPublishScreen = true,
    companion,
    companionMedia,
    ownerCompatible,
    mixedCompatible,
    call,
    e2ee
  }: {
    roomId?: string;
    livekitRoom?: string;
    peerId?: string;
    name?: string;
    principal?: GatePrincipal | null;
    surface?: RoomSurface;
    canPublishMicrophone?: boolean;
    canPublishScreen?: boolean;
    companion?: CompanionCredential;
    companionMedia?: RoomMediaAssignment;
    call?: true;
    ownerCompatible?: true;
    mixedCompatible?: true;
    /** A call client that agrees its E2EE key over participant attributes; only a call may ask. */
    e2ee?: true;
  } = {}): Promise<AdmissionIssue> {
    if (
      !apiKey ||
      !apiSecret ||
      !gateUrl ||
      !roomId ||
      !livekitRoom ||
      !peerId ||
      !principal ||
      isLiveKitOnlyIdentity(peerId) ||
      (companion && (surface !== 'main' || principal.principalType !== 'account')) ||
      (call && (surface !== 'main' || companion || principal.principalType !== 'account')) ||
      (e2ee && !call)
    ) {
      return { status: 'unavailable', admission: null };
    }
    const target = (surface === 'main' || surface === 'widget') && !call ? await resolveTarget?.(roomId) : undefined;
    if (
      (target && !target.enabled) ||
      (companionMedia &&
        (companionMedia.region !== (target?.region ?? 'spb') || companionMedia.revision !== (target?.revision ?? 0)))
    ) {
      return { status: 'unavailable', admission: null };
    }
    const liveRoom = target?.roomName ?? livekitRoom;
    const signingKey = target?.apiKey ?? apiKey;
    const signingSecret = target?.apiSecret ?? apiSecret;
    const gate = await credentials.issueCredential({
      roomId,
      peerId,
      principal,
      ...(mixedCompatible === true && surface === 'main' && !companion && !call && { mixedCompatible }),
      ...(ownerCompatible === true && surface === 'main' && !companion && !call && { ownerCompatible }),
      ...(companion && { companion }),
      ...(call && { call })
    });
    if (gate.status !== 'issued') return { status: gate.status, admission: null };
    const { credential } = gate;

    const tokenTtl = companion
      ? companion.sliding
        ? SLIDING_COMPANION_TOKEN_TTL_SECONDS
        : Math.max(1, Math.ceil((companion.expiresAt - Date.now()) / 1000))
      : ttlSeconds;
    const token = companion
      ? await signCompanion(
          signingKey,
          signingSecret,
          { roomId, livekitRoom: liveRoom, peerId, id: companion.id },
          tokenTtl
        )
      : await signParticipant(
          {
            apiKey: signingKey,
            apiSecret: signingSecret,
            roomId,
            livekitRoom: liveRoom,
            peerId,
            name,
            surface,
            canPublishMicrophone,
            canPublishScreen,
            canUpdateAttributes: e2ee === true
          },
          tokenTtl
        );
    const publicUrl = new URL(normalizeLiveKitServerUrl(target?.gateUrl ?? gateUrl));
    publicUrl.searchParams.set('vr_gate_credential', credential.value);
    return {
      status: 'issued',
      admission: {
        gateCredentialId: credential.id,
        room: liveRoom,
        token,
        ttlSeconds: tokenTtl,
        url: publicUrl.toString()
      }
    };
  }

  async function refreshCompanionToken(input: CompanionTokenInput): Promise<string | null> {
    if (!apiKey || !apiSecret) return null;
    const target = await resolveTarget?.(input.roomId);
    if (target && (!target.enabled || target.roomName !== input.livekitRoom)) return null;
    return signCompanion(
      target?.apiKey ?? apiKey,
      target?.apiSecret ?? apiSecret,
      input,
      SLIDING_COMPANION_TOKEN_TTL_SECONDS
    );
  }

  type OwnerInput = Parameters<CredentialBoundaryService['signOwnerCredential']>[0] & {
    expiresAt: Date;
    media: RoomMediaAssignment;
  };
  type MixedInput = Parameters<CredentialBoundaryService['signMediaCredential']>[0] & {
    expiresAt: Date;
    media: RoomMediaAssignment;
  };
  function ownerBootstrap(input: OwnerInput) {
    return roomBootstrap(input);
  }
  function mixedBootstrap(input: MixedInput) {
    return roomBootstrap(input);
  }

  async function roomBootstrap(
    input: OwnerInput | MixedInput
  ): Promise<LiveKitAdmission & { gateCredentialHash: string }> {
    const mixed = 'ownerId' in input;
    const { peerId, leaseId, issuedAt, expiresAt, media } = input;
    const nbf = Math.floor(issuedAt.getTime() / 1000);
    const exp = Math.floor(expiresAt.getTime() / 1000);
    if (
      !input.roomId ||
      !input.accountId ||
      !peerId ||
      normalizePeerId(peerId) !== peerId ||
      isReservedPeerId(peerId) ||
      !isUuid(leaseId) ||
      !Number.isSafeInteger(nbf) ||
      !Number.isSafeInteger(exp) ||
      exp <= nbf
    )
      throw new Error('Invalid native voice owner bootstrap');
    const target = await resolveTarget?.(input.roomId);
    if (
      !target?.enabled ||
      !target.apiKey ||
      !target.apiSecret ||
      !target.roomName ||
      !target.gateUrl ||
      target.region !== media.region ||
      target.revision !== media.revision
    )
      throw new Error('Native voice owner assignment unavailable');

    const credential = mixed ? credentials.signMediaCredential?.(input) : credentials.signOwnerCredential?.(input);
    if (!credential) throw new Error('Native voice bootstrap signer unavailable');
    const url = new URL(normalizeLiveKitServerUrl(target.gateUrl));
    url.searchParams.set('vr_gate_credential', credential.value);
    // AccessToken.toJwt uses the current time. A replay of this transfer
    // must keep its original not-before and expiry, including after restart.
    const claims = {
      iss: target.apiKey,
      sub: mixed ? nativeVoiceMediaIdentity(peerId, leaseId) : nativeVoiceOwnerIdentity(peerId, leaseId),
      nbf,
      exp,
      attributes: mixed
        ? { 'vr.media.owner': input.ownerId, 'vr.media.lease': leaseId }
        : { [NATIVE_VOICE_OWNER_ATTRIBUTE]: leaseId },
      video: {
        room: target.roomName,
        roomJoin: true,
        canSubscribe: true,
        canPublish: false,
        canPublishData: false,
        canPublishSources: [],
        canUpdateOwnMetadata: false,
        hidden: false
      }
    };
    const token = signBootstrapJwt(claims, target.apiSecret);
    return {
      gateCredentialId: leaseId,
      gateCredentialHash: credential.hash,
      room: target.roomName,
      token,
      ttlSeconds: exp - nbf,
      url: url.toString()
    };
  }

  async function privateCallBootstrap(
    input: Parameters<CredentialBoundaryService['signPrivateCallCredential']>[0]
  ): Promise<LiveKitAdmission & { gateCredentialHash: string }> {
    if (!apiKey || !apiSecret || !gateUrl || !credentials.signPrivateCallCredential)
      throw new Error('Private call admission unavailable');
    const nbf = Math.floor(input.issuedAt.getTime() / 1000);
    const exp = Math.floor(input.expiresAt.getTime() / 1000);
    if (!Number.isSafeInteger(nbf) || !Number.isSafeInteger(exp) || exp <= nbf)
      throw new Error('Invalid private call bootstrap lifetime');
    const credential = credentials.signPrivateCallCredential(input);
    const url = new URL(normalizeLiveKitServerUrl(gateUrl));
    url.searchParams.set('vr_gate_credential', credential.value);
    const room = getLiveKitRoomName(input.roomId, roomPrefix);
    const token = signBootstrapJwt(
      {
        iss: apiKey,
        sub: input.mixed ? nativeVoiceMediaIdentity(input.peerId, input.leaseId) : input.peerId,
        nbf,
        exp,
        attributes: input.mixed
          ? {
              'vr.private.call': input.callId,
              'vr.private.peer': input.remotePeerId,
              'vr.private.remote-owner': input.mixed.remoteOwner,
              'vr.media.owner': input.mixed.localOwner,
              'vr.media.lease': input.leaseId
            }
          : {
              'vr.private.call': input.callId,
              'vr.private.peer': input.remotePeerId,
              'vr.private.generation': input.leaseId.replaceAll('-', '')
            },
        video: {
          room,
          roomJoin: true,
          canSubscribe: true,
          canPublish: false,
          canPublishData: false,
          canPublishSources: [],
          canUpdateOwnMetadata: !input.mixed
        }
      },
      apiSecret
    );
    return {
      gateCredentialId: input.leaseId,
      gateCredentialHash: credential.hash,
      token,
      url: url.toString(),
      room,
      ttlSeconds: exp - nbf
    };
  }

  return Object.freeze({ issueAdmission, refreshCompanionToken, ownerBootstrap, mixedBootstrap, privateCallBootstrap });
}

function signBootstrapJwt(claims: object, secret: string): string {
  const payload =
    Buffer.from('{"alg":"HS256","typ":"JWT"}').toString('base64url') +
    '.' +
    Buffer.from(JSON.stringify(claims)).toString('base64url');
  return payload + '.' + createHmac('sha256', secret).update(payload).digest('base64url');
}

type CompanionTokenInput = { roomId: string; livekitRoom: string; peerId: string; id: string };

function signCompanion(apiKey: string, apiSecret: string, input: CompanionTokenInput, ttl: number): Promise<string> {
  const { roomId, livekitRoom, peerId, id } = input;
  const token = new AccessToken(apiKey, apiSecret, {
    identity: nativeVoiceIdentity(peerId, id),
    metadata: JSON.stringify({ roomId }),
    attributes: { [NATIVE_VOICE_LEASE_ATTRIBUTE]: id },
    ttl
  });
  token.addGrant({
    canPublish: false,
    canPublishData: false,
    canPublishSources: [],
    canSubscribe: true,
    canUpdateOwnMetadata: false,
    hidden: true,
    room: livekitRoom,
    roomJoin: true
  });
  return token.toJwt();
}

function signParticipant(
  input: {
    apiKey: string;
    apiSecret: string;
    roomId: string;
    livekitRoom: string;
    peerId: string;
    name: string;
    surface: RoomSurface;
    canPublishMicrophone: boolean;
    canPublishScreen: boolean;
    canUpdateAttributes: boolean;
  },
  ttl: number
): Promise<string> {
  const {
    apiKey,
    apiSecret,
    roomId,
    livekitRoom,
    peerId,
    name,
    surface,
    canPublishMicrophone,
    canPublishScreen,
    canUpdateAttributes
  } = input;
  const token = new AccessToken(apiKey, apiSecret, {
    identity: peerId,
    metadata: JSON.stringify({ roomId }),
    // Meet distributes display names through its in-memory API roster.
    name: surface === 'meet' ? '' : name,
    ttl
  });
  const canPublishSources = liveKitPublishSources(surface, {
    microphone: canPublishMicrophone,
    screen: canPublishScreen
  });
  // Chat, reactions and presence travel over the API, never LiveKit data packets.
  token.addGrant({
    canPublish: canPublishSources.length > 0,
    canPublishData: false,
    canPublishSources,
    canSubscribe: true,
    // A call agrees its E2EE key over participant attributes. LiveKit has no grant for attributes alone, so
    // this also lets the participant rename itself in LiveKit; call views take names from the API roster.
    canUpdateOwnMetadata: canUpdateAttributes,
    room: livekitRoom,
    roomJoin: true
  });
  return token.toJwt();
}

export type LiveKitCredentialProvider = ReturnType<typeof createLiveKitCredentialProvider>;

export { createLiveKitCredentialProvider };
