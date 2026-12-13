// Creating, renaming and deleting rooms, and the owner check every room
// mutation starts with. Quotas are enforced by the store inside the insert.

import type { Logger } from 'pino';
import type { RoomMediaRegion } from '@voiceroom/shared/contracts/rooms';
import type { LiveRoom, LobbyRoom, StoredRoom } from './room-views.ts';
import { createRoomId } from '../../platform/db/ids.ts';
import { isRoomOwner } from './room.policy.ts';
import { roomAllowsSurface, type RoomSurface } from './room-surface.policy.ts';

type RequestLog = { log?: Pick<Logger, 'warn' | 'error'> } | null;

export type CreateRoomResult =
  { status: 'created'; room: StoredRoom } | { status: 'auth_required' | 'quota_exceeded' | 'capacity_exceeded' };

export interface RoomsStore {
  roomIdExists?(roomId: string): Promise<boolean>;
  getRoom(roomId: string): Promise<StoredRoom | null>;
  claimKeyedRoom(widgetKeyHash: string): Promise<StoredRoom | null>;
  createRoomWithQuota(input: {
    kind?: RoomSurface;
    widgetChatEnabled?: boolean;
    widgetKeyHash?: string;
    creatorIp: string;
    isStatic: boolean;
    ownerId: string | null;
    name: string;
    mediaRegion?: RoomMediaRegion;
    maxKeyedRoomsPerIp?: number;
    maxOwnedStaticRoomsPerUser: number;
    maxRooms: number;
    maxTempRoomsPerIp: number;
    roomId: string;
  }): Promise<CreateRoomResult>;
  updateRoom(roomId: string, patch: { name: string }): Promise<StoredRoom | null>;
  deleteRoom(roomId: string): Promise<{ avatarKey?: string | null } | null>;
}

export interface RoomLimits {
  maxRooms: number;
  maxOwnedStaticRoomsPerUser: number;
  maxTempRoomsPerIp: number;
  /** Live rooms opened by site keys; 0 or absent means no limit. */
  maxKeyedRoomsPerIp?: number;
}

export interface RoomsServiceDeps {
  store(): RoomsStore;
  /** The stored room joined with its live roster, or null. */
  getRoom(roomId: string): Promise<LiveRoom | null>;
  limits: RoomLimits;
  /** Broadcasts room.updated and returns the lobby card it sent. */
  announceRoomUpdate(roomId: string, room: StoredRoom): LobbyRoom;
  /** Everything after the durable soft-delete: events, invitations, peers, avatar. */
  finishRoomDeletion(roomId: string, options: { avatarKey: string | null; request: RequestLog }): Promise<void>;
  newRoomId?: () => string;
}

export type OwnerCheck =
  { status: 'owner'; room: LiveRoom } | { status: 'unauthenticated' | 'not_found' | 'forbidden' };

export function createRoomCreation(
  deps: Pick<RoomsServiceDeps, 'limits' | 'newRoomId'> & {
    store(): Pick<RoomsStore, 'roomIdExists' | 'getRoom' | 'createRoomWithQuota'>;
  }
) {
  const newRoomId = deps.newRoomId || createRoomId;

  async function isTaken(roomId: string): Promise<boolean> {
    const store = deps.store();
    return store.roomIdExists ? store.roomIdExists(roomId) : Boolean(await store.getRoom(roomId));
  }

  async function createRoom(input: {
    kind?: RoomSurface;
    widgetChatEnabled?: boolean;
    widgetKeyHash?: string;
    creatorIp: string;
    isStatic: boolean;
    ownerId: string | null;
    name: string;
    mediaRegion?: RoomMediaRegion;
  }): Promise<CreateRoomResult> {
    let roomId = newRoomId();
    while (await isTaken(roomId)) roomId = newRoomId();
    const { mediaRegion, ...room } = input;
    return deps.store().createRoomWithQuota({
      ...room,
      ...(mediaRegion ? { mediaRegion } : {}),
      ...(deps.limits.maxKeyedRoomsPerIp ? { maxKeyedRoomsPerIp: deps.limits.maxKeyedRoomsPerIp } : {}),
      maxOwnedStaticRoomsPerUser: deps.limits.maxOwnedStaticRoomsPerUser,
      maxRooms: deps.limits.maxRooms,
      maxTempRoomsPerIp: deps.limits.maxTempRoomsPerIp,
      roomId
    });
  }

  return createRoom;
}

export function createRoomsService(deps: RoomsServiceDeps) {
  const createRoom = createRoomCreation(deps);

  // Only a persistent room has an owner; temporary rooms cannot be changed.
  async function checkOwner(userId: string | null | undefined, roomId: string): Promise<OwnerCheck> {
    if (!userId) return { status: 'unauthenticated' };
    const room = await deps.getRoom(roomId);
    if (!room || !roomAllowsSurface(room, 'main')) return { status: 'not_found' };
    if (!isRoomOwner(room, userId)) return { status: 'forbidden' };
    return { status: 'owner', room };
  }

  // Legacy visual fields are ignored; only the name is mutable.
  async function rename(
    roomId: string,
    name: string
  ): Promise<{ status: 'renamed'; room: LobbyRoom } | { status: 'not_found' }> {
    const updated = await deps.store().updateRoom(roomId, { name });
    // Lost a race with a concurrent delete (UPDATE matched 0 rows).
    if (!updated) return { status: 'not_found' };
    // The broadcast card is the same for everyone; the answer goes to the owner.
    return { status: 'renamed', room: { ...deps.announceRoomUpdate(roomId, updated), relationship: 'owner' } };
  }

  async function remove(roomId: string, request: RequestLog): Promise<{ status: 'deleted' | 'not_found' }> {
    const deleted = await deps.store().deleteRoom(roomId);
    if (!deleted) return { status: 'not_found' };
    await deps.finishRoomDeletion(roomId, { avatarKey: deleted.avatarKey ?? null, request });
    return { status: 'deleted' };
  }

  return {
    createRoom,
    claimKeyedRoom: (widgetKeyHash: string) => deps.store().claimKeyedRoom(widgetKeyHash),
    checkOwner,
    rename,
    remove
  };
}

export type RoomsService = ReturnType<typeof createRoomsService>;
