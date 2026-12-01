// The LiveKit side of the API: its configuration (read per call, so a test
// that changes LIVEKIT_* sees it) and the admin calls that remove or mute a
// participant.

import { RoomServiceClient, ServerError } from 'livekit-server-sdk';
import type { Logger } from 'pino';
import { createLiveKitAdmin } from '../domains/admission/livekit-admin.ts';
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
  return {
    config: liveKitConfig,
    roomName,
    regions,
    defaultRegion,
    resolveTarget,
    probeRegion,
    retireRoom,
    removeParticipant: admin.removeParticipant,
    removeCallParticipant: (roomId: string, peerId: string) => admin.removeParticipant(roomId, peerId, true),
    removeNativeVoiceParticipant: admin.removeNativeVoiceParticipant,
    setParticipantMuted: admin.setParticipantMuted
  };
}

export type LiveKit = ReturnType<typeof createLiveKit>;
