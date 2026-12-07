// The LiveKit side of the API: its configuration (read per call, so a test
// that changes LIVEKIT_* sees it) and the admin calls that remove or mute a
// participant.

import { RoomServiceClient, ServerError, TrackSource } from 'livekit-server-sdk';
import type { NativeVoiceMediaSource } from '@voiceroom/shared/contracts/admission';
import { isReservedPeerId, isUuid, nativeVoiceMediaIdentity, normalizePeerId } from '@voiceroom/shared/validation';
import { validMediaSources } from '../domains/admission/gate-credential-signer.ts';
import type { Logger } from 'pino';
import { createLiveKitAdmin, isNativeVoiceParticipantAbsent } from '../domains/admission/livekit-admin.ts';
import {
  liveKitHttpUrl,
  readLiveKitConfig,
  type LiveKitTarget,
  type MediaRegion,
  type RoomMediaAssignment
} from '../domains/admission/livekit-config.ts';
import { getLiveKitRoomName } from '../domains/admission/livekit-token-binding.mts';
import { readLiveKitSecondaryConfig, type readApiConfig } from './config.ts';

type ApiConfig = ReturnType<typeof readApiConfig>;

export function createLiveKit(
  config: Pick<ApiConfig, 'LIVEKIT_GATE_PUBLIC_URL' | 'LIVEKIT_GATE_SECRET' | 'LIVEKIT_ROOM_PREFIX'>,
  env: NodeJS.ProcessEnv,
  logger: () => Pick<Logger, 'error'>,
  lookupRoomMedia?: (roomId: string) => Promise<RoomMediaAssignment | null>
) {
  const liveKitConfig = () =>
    readLiveKitConfig(env, { gatePublicUrl: config.LIVEKIT_GATE_PUBLIC_URL, gateSecret: config.LIVEKIT_GATE_SECRET });
  const secondary = lookupRoomMedia ? readLiveKitSecondaryConfig(env) : null;
  const regions: readonly MediaRegion[] = secondary ? ['spb', 'moscow'] : ['spb'];
  // Every call starts on Moscow when it is configured; Petersburg is chosen per call.
  const defaultRegion: MediaRegion = secondary ? 'moscow' : 'spb';
  const defaultAssignment: RoomMediaAssignment = { region: 'spb', revision: 0 };
  const roomName = (roomId: string): string => getLiveKitRoomName(roomId, config.LIVEKIT_ROOM_PREFIX);

  function configForRegion(region: MediaRegion) {
    const primary = liveKitConfig();
    if (region === 'spb') return primary;
    if (!secondary) throw new Error('The secondary LiveKit node is not configured');
    const adminUrl = liveKitHttpUrl(secondary.url);
    return {
      ...primary,
      ...secondary,
      adminUrl,
      enabled: primary.enabled && adminUrl !== primary.adminUrl && adminUrl !== liveKitHttpUrl(primary.gateUrl)
    };
  }

  async function resolveTarget(roomId: string, admitted?: RoomMediaAssignment): Promise<LiveKitTarget> {
    const assignment =
      admitted ?? (secondary ? ((await lookupRoomMedia?.(roomId)) ?? defaultAssignment) : defaultAssignment);
    return {
      ...configForRegion(assignment.region),
      ...assignment,
      roomName: getLiveKitRoomName(roomId, config.LIVEKIT_ROOM_PREFIX, assignment.revision)
    };
  }

  function roomService(region: MediaRegion): RoomServiceClient {
    const target = configForRegion(region);
    if (!target.enabled) throw new Error('The selected LiveKit node is unavailable');
    return new RoomServiceClient(target.adminUrl, target.apiKey, target.apiSecret, {
      requestTimeout: 3,
      failover: false
    });
  }

  async function probeRegion(region: MediaRegion): Promise<void> {
    await roomService(region).listRooms();
  }

  async function retireRoom(roomId: string, previous: RoomMediaAssignment): Promise<void> {
    try {
      await roomService(previous.region).deleteRoom(
        getLiveKitRoomName(roomId, config.LIVEKIT_ROOM_PREFIX, previous.revision)
      );
    } catch (error) {
      if (!(error instanceof ServerError && error.status === 404 && error.code === 'not_found')) throw error;
    }
  }

  const admin = createLiveKitAdmin({ config: liveKitConfig, roomName, logger, resolveTarget });
  async function ownerParticipant(roomId: string, identity: string, media: RoomMediaAssignment) {
    const target = await resolveTarget(roomId, media);
    return roomService(media.region).getParticipant(target.roomName, identity);
  }
  async function grantOwnerMicrophone(
    roomId: string,
    identity: string,
    media: RoomMediaAssignment,
    updateAttributes = false
  ) {
    const target = await resolveTarget(roomId, media);
    return roomService(media.region).updateParticipant(target.roomName, identity, {
      permission: {
        canPublish: true,
        canSubscribe: true,
        canPublishData: false,
        canPublishSources: [TrackSource.MICROPHONE],
        canUpdateMetadata: updateAttributes
      }
    });
  }
  async function setOwnerRawVideo(
    roomId: string,
    identity: string,
    media: RoomMediaAssignment,
    leaseId: string,
    expectedSid: string,
    sources: readonly ('camera' | 'screen_share')[]
  ) {
    const target = await resolveTarget(roomId, media);
    const client = roomService(media.region);
    const before = await client.getParticipant(target.roomName, identity);
    const bound = (participant: typeof before) =>
      participant.sid === expectedSid &&
      participant.identity === identity &&
      participant.attributes['vr.owner.lease'] === leaseId &&
      participant.permission?.canPublish === true &&
      participant.permission.canSubscribe &&
      !participant.permission.canPublishData &&
      !participant.permission.canUpdateMetadata &&
      participant.permission.canPublishSources.includes(TrackSource.MICROPHONE);
    if (!bound(before)) throw new Error('Voice owner permission scope is stale');
    const allowed = [
      TrackSource.MICROPHONE,
      ...sources.map((source) => (source === 'camera' ? TrackSource.CAMERA : TrackSource.SCREEN_SHARE))
    ];
    const participant = await client.updateParticipant(target.roomName, identity, {
      permission: {
        canPublish: true,
        canSubscribe: true,
        canPublishData: false,
        canUpdateMetadata: false,
        canPublishSources: allowed
      }
    });
    const actual = participant.permission?.canPublishSources;
    if (
      !bound(participant) ||
      !actual ||
      actual.length !== allowed.length ||
      !allowed.every((source) => actual.includes(source))
    )
      throw new Error('Voice owner video permission is unconfirmed');
  }
  async function grantMediaSources(
    roomId: string,
    peerId: string,
    media: RoomMediaAssignment,
    ownerId: string,
    leaseId: string,
    expectedSid: string,
    sources: readonly NativeVoiceMediaSource[],
    privateCall?: { callId: string; peerId: string; ownerId: string }
  ) {
    if (
      !expectedSid ||
      !isUuid(ownerId) ||
      !isUuid(leaseId) ||
      ownerId === leaseId ||
      !peerId ||
      normalizePeerId(peerId) !== peerId ||
      isReservedPeerId(peerId) ||
      !validMediaSources(sources) ||
      !sources.length
    )
      throw new Error('Invalid media child permission scope');
    const sourceValues = {
      camera: TrackSource.CAMERA,
      screen_share: TrackSource.SCREEN_SHARE,
      screen_share_audio: TrackSource.SCREEN_SHARE_AUDIO
    };
    const allowed = sources.map((source) => sourceValues[source]);
    const client = roomService(media.region);
    const target = await resolveTarget(roomId, media);
    const identity = nativeVoiceMediaIdentity(peerId, leaseId);
    const bound = (member: Awaited<ReturnType<typeof client.getParticipant>>) =>
      member.sid === expectedSid &&
      member.identity === identity &&
      member.attributes['vr.media.owner'] === ownerId &&
      member.attributes['vr.media.lease'] === leaseId &&
      (!privateCall ||
        (member.attributes['vr.private.call'] === privateCall.callId &&
          member.attributes['vr.private.peer'] === privateCall.peerId &&
          member.attributes['vr.private.remote-owner'] === privateCall.ownerId)) &&
      member.permission?.canSubscribe === true &&
      !member.permission.canUpdateMetadata &&
      !member.permission.canPublishData;
    const before = await client.getParticipant(target.roomName, identity);
    if (!bound(before) || before.permission?.canPublish !== false || before.permission.canPublishSources.length !== 0)
      throw new Error('Media child bootstrap is unconfirmed');
    const member = await client.updateParticipant(target.roomName, identity, {
      permission: {
        canSubscribe: true,
        canPublish: true,
        canUpdateMetadata: false,
        canPublishData: false,
        canPublishSources: allowed
      }
    });
    const granted = member.permission?.canPublishSources;
    if (
      !bound(member) ||
      !member.permission?.canPublish ||
      !granted ||
      granted.length !== allowed.length ||
      !allowed.every((source) => granted.includes(source))
    )
      throw new Error('Media child grant is unconfirmed');
    return member;
  }
  async function retireVoiceOwner(roomId: string, identity: string, media: RoomMediaAssignment) {
    const target = await resolveTarget(roomId, media);
    try {
      const member = await roomService(media.region).updateParticipant(target.roomName, identity, {
        permission: {
          canPublish: false,
          canSubscribe: true,
          canPublishData: false,
          canPublishSources: [],
          canUpdateMetadata: false
        }
      });
      if (member.permission?.canPublish !== false) throw new Error('Voice owner publication cutoff is unconfirmed');
    } catch (error) {
      if (!isNativeVoiceParticipantAbsent(error)) throw error;
    }
    await admin.removeNativeVoiceParticipant(roomId, identity, media);
  }
  return {
    config: liveKitConfig,
    roomName,
    regions,
    defaultRegion,
    resolveTarget,
    probeRegion,
    retireRoom,
    ownerParticipant,
    grantOwnerMicrophone,
    setOwnerRawVideo,
    grantMediaSources,
    retireVoiceOwner,
    removeParticipant: admin.removeParticipant,
    removeCallParticipant: (roomId: string, peerId: string) => admin.removeParticipant(roomId, peerId, true),
    removeNativeVoiceParticipant: admin.removeNativeVoiceParticipant,
    setParticipantMuted: admin.setParticipantMuted
  };
}

export type LiveKit = ReturnType<typeof createLiveKit>;
