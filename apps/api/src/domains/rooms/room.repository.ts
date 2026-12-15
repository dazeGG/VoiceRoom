// The rooms table: creation under quota, rename, avatar, the empty/idle
// lifecycle and the purge of what was deleted long enough ago.

import { sql, type Selectable } from 'kysely';
import type { RoomMediaRegion } from '@voiceroom/shared/contracts/rooms';
import type { Database } from '../../platform/db/kysely.ts';
import type { Rooms } from '../../platform/db/schema.ts';
import { createRoomId, createRowId } from '../../platform/db/ids.ts';
import { toDate, toMillis } from '../../platform/epoch-millis.ts';
import type { RoomKind, RoomSurface } from './room-surface.policy.ts';

/** A room row, plus the per-user columns some listings add. */
type OptionalRoomColumns = 'kind' | 'widget_chat_enabled' | 'widget_key_hash' | 'media_region' | 'media_revision';

export type RoomRow = Omit<Selectable<Rooms>, OptionalRoomColumns> &
  Partial<Pick<Selectable<Rooms>, OptionalRoomColumns>> & {
    last_message_at?: Date | null;
    unread_count?: number;
  };
export type StoredRoom = ReturnType<typeof mapRoom>;
export type RoomCreation =
  | { room: StoredRoom; status: 'created' }
  | { room: null; status: 'auth_required' | 'quota_exceeded' | 'capacity_exceeded' };

export function normalizePositiveInt(value: unknown, fallback: number): number {
  const next = Number(value);
  return Number.isFinite(next) && next >= 0 ? next : fallback;
}

function storedRoomKind(kind: string | undefined): RoomKind {
  if (kind === undefined) return 'main';
  if (kind === 'main' || kind === 'widget' || kind === 'meet' || kind === 'call') return kind;
  throw new Error('Invalid stored room kind');
}

export function mapRoom(row: RoomRow) {
  return {
    avatarKey: row.avatar_key || null,
    createdAt: toMillis(row.created_at),
    creatorIp: row.creator_ip || '',
    emptySince: row.empty_since ? toMillis(row.empty_since) : null,
    id: row.id,
    isStatic: Boolean(row.is_static),
    kind: storedRoomKind(row.kind),
    widgetChatEnabled: row.widget_chat_enabled ?? false,
    ...(row.media_region !== undefined && {
      mediaRegion: row.media_region === 'moscow' ? ('moscow' as const) : ('spb' as const),
      mediaRevision: row.media_revision ?? 0
    }),
    lastMessageAt: Object.hasOwn(row, 'last_message_at')
      ? row.last_message_at
        ? toMillis(row.last_message_at)
        : null
      : undefined,
    name: row.name || '',
    ownerId: row.owner_id || null,
    unreadCount: Object.hasOwn(row, 'unread_count') ? normalizePositiveInt(row.unread_count, 0) : undefined,
    updatedAt: toMillis(row.updated_at)
  };
}

export function mapRoomOrNull(row: RoomRow | undefined): StoredRoom | null {
  return row ? mapRoom(row) : null;
}

function roomIdFrom(roomOrId: string | { id?: string } | null | undefined): string | undefined {
  return typeof roomOrId === 'string' ? roomOrId : roomOrId?.id;
}

const countAll = sql<number>`COUNT(*)::int`.as('count');

/** Serializes room creation across replicas: quotas count rooms other creators may be adding. */
async function lockRoomCreation(db: Database): Promise<void> {
  await sql`SELECT pg_advisory_xact_lock(hashtext(${'voice-room:create-room'}))`.execute(db);
}

async function countOwnedStaticRooms(db: Database, userId: string): Promise<number> {
  const row = await db
    .selectFrom('room_memberships as rm')
    .innerJoin('rooms as r', 'r.id', 'rm.room_id')
    .select(countAll)
    .where('rm.user_id', '=', userId)
    .where('rm.role', '=', 'owner')
    .where('r.is_static', '=', true)
    .where('r.deleted_at', 'is', null)
    .executeTakeFirst();
  return row?.count || 0;
}

/** Rooms a site opened by key have their own allowance: a key means one known meeting, not another free room. */
async function countTemporaryRoomsForIp(db: Database, creatorIp: string, keyed: boolean): Promise<number> {
  const row = await db
    .selectFrom('rooms')
    .select(countAll)
    .where('creator_ip', '=', creatorIp)
    .where('widget_key_hash', keyed ? 'is not' : 'is', null)
    .where('deleted_at', 'is', null)
    .where('is_static', '=', false)
    .where('kind', '!=', 'call')
    .executeTakeFirst();
  return row?.count || 0;
}

/** The live room of a key. An empty one starts its idle time again, so it outlives the join that follows. */
async function claimKeyedRoom(db: Database, widgetKeyHash: string, now: number): Promise<StoredRoom | null> {
  const row = await db
    .updateTable('rooms')
    .set({
      empty_since: sql<Date | null>`CASE WHEN empty_since IS NULL THEN NULL ELSE ${toDate(now)}::timestamptz END`
    })
    .where('widget_key_hash', '=', widgetKeyHash)
    .where('deleted_at', 'is', null)
    .returningAll()
    .executeTakeFirst();
  return mapRoomOrNull(row);
}

async function countLiveRooms(db: Database): Promise<number> {
  const row = await db.selectFrom('rooms').select(countAll).where('deleted_at', 'is', null).executeTakeFirst();
  return row?.count || 0;
}

async function countLiveTemporaryRooms(db: Database): Promise<number> {
  const row = await db
    .selectFrom('rooms')
    .select(countAll)
    .where('deleted_at', 'is', null)
    .where('is_static', '=', false)
    .where('kind', '!=', 'call')
    .executeTakeFirst();
  return row?.count || 0;
}

type NewRoom = {
  kind: RoomKind;
  widgetChatEnabled: boolean;
  widgetKeyHash?: string | null;
  id: string;
  creatorIp: string;
  isStatic: boolean;
  ownerId: string | null;
  name: string;
  mediaRegion?: RoomMediaRegion;
  at: Date;
};

function storedMediaRegion(room: NewRoom): RoomMediaRegion {
  return (room.kind === 'main' || room.kind === 'widget') && room.mediaRegion === 'moscow' ? 'moscow' : 'spb';
}

function insertRoom(db: Database, room: NewRoom) {
  return db
    .insertInto('rooms')
    .values({
      id: room.id,
      kind: room.kind,
      widget_chat_enabled: room.widgetChatEnabled,
      ...(room.widgetKeyHash ? { widget_key_hash: room.widgetKeyHash } : {}),
      creator_ip: room.creatorIp,
      is_static: room.isStatic,
      owner_id: room.ownerId,
      name: room.name,
      media_region: storedMediaRegion(room),
      created_at: room.at,
      updated_at: room.at,
      empty_since: room.at
    })
    .returningAll()
    .executeTakeFirstOrThrow();
}

/** Uses the caller's transaction so the private room and its Ring are reserved together. */
export async function createCallRoom(db: Database, now = Date.now()): Promise<StoredRoom> {
  return mapRoom(
    await insertRoom(db, {
      id: createRowId(),
      kind: 'call',
      widgetChatEnabled: false,
      isStatic: false,
      creatorIp: '',
      ownerId: null,
      name: '',
      at: toDate(now)
    })
  );
}

export async function deleteCallRoom(db: Database, roomId: string): Promise<void> {
  await db.deleteFrom('rooms').where('id', '=', roomId).where('kind', '=', 'call').execute();
}

export function createRoomRepository({ db, roomIdleTtlMs = 15 * 60 * 1000 }: { db: Database; roomIdleTtlMs?: number }) {
  async function createRoom({
    roomId = createRoomId(),
    creatorIp,
    kind = 'main',
    widgetChatEnabled = false,
    isStatic = false,
    ownerId = null,
    name = '',
    mediaRegion,
    now = Date.now()
  }: {
    roomId?: string;
    creatorIp?: unknown;
    kind?: RoomSurface;
    widgetChatEnabled?: boolean;
    isStatic?: boolean;
    ownerId?: string | null;
    name?: unknown;
    mediaRegion?: RoomMediaRegion;
    now?: number;
  }) {
    const id = String(roomId || '').trim();
    if (!id) {
      throw new Error('Room id is required');
    }
    const row = await insertRoom(db, {
      id,
      kind,
      widgetChatEnabled,
      creatorIp: typeof creatorIp === 'string' ? creatorIp : '',
      isStatic: Boolean(isStatic),
      ownerId: ownerId || null,
      name: typeof name === 'string' ? name : '',
      ...(mediaRegion ? { mediaRegion } : {}),
      at: toDate(now)
    });
    return mapRoom(row);
  }

  async function createRoomWithQuota({
    roomId = createRoomId(),
    creatorIp,
    kind = 'main',
    widgetChatEnabled = false,
    widgetKeyHash = null,
    isStatic = false,
    ownerId = null,
    name = '',
    mediaRegion,
    maxKeyedRoomsPerIp = 0,
    maxOwnedStaticRoomsPerUser = 3,
    maxQuotaRoomsPerIp = 0,
    maxRooms = 100,
    maxTempRoomsPerIp = maxQuotaRoomsPerIp,
    now = Date.now()
  }: {
    roomId?: string;
    creatorIp?: unknown;
    kind?: RoomSurface;
    widgetChatEnabled?: boolean;
    widgetKeyHash?: string | null;
    isStatic?: boolean;
    ownerId?: string | null;
    name?: unknown;
    mediaRegion?: RoomMediaRegion;
    maxKeyedRoomsPerIp?: number;
    maxOwnedStaticRoomsPerUser?: number;
    maxQuotaRoomsPerIp?: number;
    maxRooms?: number;
    maxTempRoomsPerIp?: number;
    now?: number;
  }): Promise<RoomCreation> {
    const id = String(roomId || '').trim();
    if (!id) {
      throw new Error('Room id is required');
    }

    return db.transaction().execute(async (trx): Promise<RoomCreation> => {
      await lockRoomCreation(trx);

      const normalizedCreatorIp = typeof creatorIp === 'string' ? creatorIp : '';
      if (isStatic && !ownerId) {
        return { room: null, status: 'auth_required' };
      }
      if (isStatic && ownerId && maxOwnedStaticRoomsPerUser > 0) {
        if ((await countOwnedStaticRooms(trx, ownerId)) >= maxOwnedStaticRoomsPerUser) {
          return { room: null, status: 'quota_exceeded' };
        }
      }
      if (widgetKeyHash) {
        // Two guests may arrive together; the second one gets the room of the first.
        const existing = await claimKeyedRoom(trx, widgetKeyHash, now);
        if (existing) return { room: existing, status: 'created' };
      }
      const maxRoomsPerIp = widgetKeyHash ? maxKeyedRoomsPerIp : maxTempRoomsPerIp;
      if (!isStatic && maxRoomsPerIp > 0) {
        if ((await countTemporaryRoomsForIp(trx, normalizedCreatorIp, Boolean(widgetKeyHash))) >= maxRoomsPerIp) {
          return { room: null, status: 'quota_exceeded' };
        }
      }
      // maxRooms caps temporary rooms only. Persistent rooms are capped per
      // owner and never expire, so counting them here would lock everyone out
      // of creating rooms once enough accounts made theirs.
      if (!isStatic && (await countLiveTemporaryRooms(trx)) >= maxRooms) {
        return { room: null, status: 'capacity_exceeded' };
      }

      const at = toDate(now);
      const inserted = await insertRoom(trx, {
        id,
        kind,
        widgetChatEnabled,
        widgetKeyHash,
        creatorIp: normalizedCreatorIp,
        isStatic: Boolean(isStatic),
        ownerId: ownerId || null,
        name: typeof name === 'string' ? name : '',
        ...(mediaRegion ? { mediaRegion } : {}),
        at
      });
      if (isStatic && ownerId) {
        await trx
          .insertInto('room_memberships')
          .values({ id: createRowId(), room_id: id, user_id: ownerId, role: 'owner', created_at: at, updated_at: at })
          .onConflict((oc) =>
            oc.columns(['room_id', 'user_id']).doUpdateSet((eb) => ({
              role: 'owner',
              updated_at: eb.ref('excluded.updated_at')
            }))
          )
          .execute();
      }

      return { room: mapRoom(inserted), status: 'created' };
    });
  }

  async function getRoom(roomId: string) {
    const row = await db
      .selectFrom('rooms')
      .selectAll()
      .where('id', '=', roomId)
      .where('deleted_at', 'is', null)
      .executeTakeFirst();
    return mapRoomOrNull(row);
  }

  async function roomIdExists(roomId: string): Promise<boolean> {
    const row = await db.selectFrom('rooms').select('id').where('id', '=', roomId).limit(1).executeTakeFirst();
    return Boolean(row);
  }

  async function updateRoom(roomId: string, { name = '' }: { name?: unknown } = {}, now: number = Date.now()) {
    const row = await db
      .updateTable('rooms')
      .set({ name: typeof name === 'string' ? name : '', updated_at: toDate(now) })
      .where('id', '=', roomId)
      .where('deleted_at', 'is', null)
      .returningAll()
      .executeTakeFirst();
    return mapRoomOrNull(row);
  }

  async function switchRoomMediaRegion(input: {
    roomId: string;
    region: RoomMediaRegion;
    revision: number;
    ownerId: string | null;
  }): Promise<StoredRoom | null> {
    const { roomId, region, revision, ownerId } = input;
    const row = await db
      .updateTable('rooms')
      .set({ media_region: region, media_revision: revision + 1 })
      .where('id', '=', roomId)
      .where('kind', '=', 'main')
      .where('deleted_at', 'is', null)
      .where('media_revision', '=', revision)
      .where('is_static', '=', ownerId !== null)
      .where('owner_id', ownerId === null ? 'is' : '=', ownerId)
      .returningAll()
      .executeTakeFirst();
    return mapRoomOrNull(row);
  }

  /**
   * The media server is chosen per call: once a room is empty it returns to
   * the default. Only rooms still marked empty change, so a call that started
   * meanwhile keeps its server. Answers the rooms that changed.
   */
  async function resetEmptyRoomMediaRegion(region: RoomMediaRegion, roomId?: string): Promise<StoredRoom[]> {
    let query = db
      .updateTable('rooms')
      .set((eb) => ({ media_region: region, media_revision: eb('media_revision', '+', 1) }))
      .where('kind', '=', 'main')
      .where('deleted_at', 'is', null)
      .where('empty_since', 'is not', null)
      .where('media_region', '!=', region);
    if (roomId !== undefined) query = query.where('id', '=', roomId);
    const rows = await query.returningAll().execute();
    return rows.map(mapRoom);
  }

  async function updateRoomAvatar(roomId: string, avatarKey: string | null = null, now: number = Date.now()) {
    const row = await db
      .updateTable('rooms')
      .set({ avatar_key: avatarKey || null, updated_at: toDate(now) })
      .where('id', '=', roomId)
      .where('deleted_at', 'is', null)
      .where('is_static', '=', true)
      .returningAll()
      .executeTakeFirst();
    return mapRoomOrNull(row);
  }

  async function swapRoomAvatar(roomId: string, avatarKey: string | null = null, now: number = Date.now()) {
    return db.transaction().execute(async (trx) => {
      const current = await trx
        .selectFrom('rooms')
        .select('avatar_key')
        .where('id', '=', roomId)
        .where('deleted_at', 'is', null)
        .where('is_static', '=', true)
        .forUpdate()
        .executeTakeFirst();
      if (!current) return { previousAvatarKey: null, room: null };
      const row = await trx
        .updateTable('rooms')
        .set({ avatar_key: avatarKey || null, updated_at: toDate(now) })
        .where('id', '=', roomId)
        .returningAll()
        .executeTakeFirst();
      return { previousAvatarKey: current.avatar_key || null, room: mapRoomOrNull(row) };
    });
  }

  async function listAvatarKeys(): Promise<string[]> {
    const rows = await db
      .selectFrom('rooms')
      .select('avatar_key')
      .where('avatar_key', 'is not', null)
      .where('deleted_at', 'is', null)
      .execute();
    return rows.map((row) => row.avatar_key).filter((key): key is string => Boolean(key));
  }

  async function deleteRoom(roomId: string, now: number = Date.now()) {
    const at = toDate(now);
    const row = await db
      .updateTable('rooms')
      .set((eb) => ({ deleted_at: eb.fn.coalesce('deleted_at', eb.val(at)), updated_at: at }))
      .where('id', '=', roomId)
      .where('deleted_at', 'is', null)
      .returningAll()
      .executeTakeFirst();
    return mapRoomOrNull(row);
  }

  async function markRoomActive(roomOrId: string | { id?: string } | null | undefined, now: number = Date.now()) {
    const roomId = roomIdFrom(roomOrId);
    if (!roomId) return null;
    const row = await db
      .updateTable('rooms')
      .set({ empty_since: null, updated_at: toDate(now) })
      .where('id', '=', roomId)
      .where('deleted_at', 'is', null)
      .returningAll()
      .executeTakeFirst();
    return mapRoomOrNull(row);
  }

  async function markRoomEmpty(roomOrId: string | { id?: string } | null | undefined, now: number = Date.now()) {
    const roomId = roomIdFrom(roomOrId);
    if (!roomId) return null;
    const at = toDate(now);
    const row = await db
      .updateTable('rooms')
      .set((eb) => ({ empty_since: eb.fn.coalesce('empty_since', eb.val(at)), updated_at: at }))
      .where('id', '=', roomId)
      .where('deleted_at', 'is', null)
      .returningAll()
      .executeTakeFirst();
    return mapRoomOrNull(row);
  }

  function countRooms(): Promise<number> {
    return countLiveRooms(db);
  }

  function countQuotaRoomsForIp(creatorIp: unknown): Promise<number> {
    return countTemporaryRoomsForIp(db, typeof creatorIp === 'string' ? creatorIp : '', false);
  }

  async function countOwnedStaticRoomsForUser(userId: string | null | undefined): Promise<number> {
    if (!userId) return 0;
    return countOwnedStaticRooms(db, userId);
  }

  async function countEmptyRoomsForIp(creatorIp: unknown): Promise<number> {
    return countQuotaRoomsForIp(creatorIp);
  }

  async function pruneRooms(now: number = Date.now()): Promise<boolean> {
    const nowDate = toDate(now);
    const result = await db
      .updateTable('rooms')
      .set({ deleted_at: nowDate, updated_at: nowDate })
      .where('deleted_at', 'is', null)
      .where('is_static', '=', false)
      .where('kind', '!=', 'call')
      .where('empty_since', 'is not', null)
      .where('empty_since', '<=', toDate(now - roomIdleTtlMs))
      .executeTakeFirst();
    return result.numUpdatedRows > 0n;
  }

  async function markActiveTemporaryRoomsEmpty(now: number = Date.now(), preserve: string[] = []) {
    const at = toDate(now);
    const result = await db
      .updateTable('rooms')
      .set({ empty_since: at, updated_at: at })
      .where('deleted_at', 'is', null)
      .where('is_static', '=', false)
      .where('kind', '!=', 'call')
      .$if(preserve.length > 0, (q) => q.where('id', 'not in', preserve))
      .where('empty_since', 'is', null)
      .executeTakeFirst();
    return Number(result.numUpdatedRows);
  }

  // Meet has no post-call retention window. Deleting the room also deletes
  // its identities, gate credentials and principal epochs through their FKs.
  async function deleteMeetRooms(now?: number): Promise<boolean> {
    let rooms = db.deleteFrom('rooms').where('kind', '=', 'meet');
    if (now !== undefined) rooms = rooms.where('empty_since', '<=', toDate(now - roomIdleTtlMs));
    const result = await rooms.executeTakeFirst();
    return result.numDeletedRows > 0n;
  }

  async function listRoomsForOwner(ownerId: string | null | undefined) {
    if (!ownerId) return [];
    const rows = await db
      .selectFrom('room_memberships as rm')
      .innerJoin('rooms as r', 'r.id', 'rm.room_id')
      .selectAll('r')
      .where('rm.user_id', '=', ownerId)
      .where('rm.role', '=', 'owner')
      .where('r.kind', '=', 'main')
      .where('r.deleted_at', 'is', null)
      .orderBy('r.created_at', 'desc')
      .execute();
    return rows.map(mapRoom);
  }

  // Deleted messages, rooms and stale guest identities leave for good once they
  // are older than the retention window, a bounded batch per call.
  async function purgeDeleted({
    olderThanMs = 30 * 24 * 60 * 60 * 1000,
    batchSize = 5000,
    now = Date.now()
  }: { olderThanMs?: number; batchSize?: number; now?: number } = {}) {
    const cutoff = toDate(now - normalizePositiveInt(olderThanMs, 30 * 24 * 60 * 60 * 1000));
    const limit = Math.max(1, normalizePositiveInt(batchSize, 5000));
    return db.transaction().execute(async (trx) => {
      // Attachments are the one reference that does not cascade. Unbind the ones
      // on messages that may go now, whether deleted on their own or with their
      // room, and mark them deleted so media cleanup removes the files.
      await trx
        .updateTable('message_attachments')
        .set((eb) => ({
          state: 'deleted',
          deleted_at: eb.fn.coalesce('deleted_at', sql<Date>`current_timestamp`),
          room_message_id: null,
          attachment_order: null,
          bound_at: null,
          updated_at: sql<Date>`current_timestamp`
        }))
        .where('room_message_id', 'in', (eb) =>
          eb
            .selectFrom('room_messages as m')
            .leftJoin('rooms as r', 'r.id', 'm.room_id')
            .select('m.id')
            .where((w) =>
              w.or([
                w.and([w('m.deleted_at', 'is not', null), w('m.deleted_at', '<', cutoff)]),
                w.and([w('r.deleted_at', 'is not', null), w('r.deleted_at', '<', cutoff)])
              ])
            )
        )
        .execute();
      const messages = await trx
        .deleteFrom('room_messages')
        .where('id', 'in', (eb) =>
          eb
            .selectFrom('room_messages')
            .select('id')
            .where('deleted_at', 'is not', null)
            .where('deleted_at', '<', cutoff)
            .orderBy('deleted_at', 'asc')
            .limit(limit)
        )
        .executeTakeFirst();
      const rooms = await trx
        .deleteFrom('rooms')
        .where('id', 'in', (eb) =>
          eb
            .selectFrom('rooms')
            .select('id')
            .where('kind', '!=', 'call')
            .where('deleted_at', 'is not', null)
            .where('deleted_at', '<', cutoff)
            .orderBy('deleted_at', 'asc')
            .limit(limit)
        )
        .executeTakeFirst();
      const identities = await trx
        .deleteFrom('room_peer_identities')
        .where('id', 'in', (eb) =>
          eb
            .selectFrom('room_peer_identities')
            .select('id')
            .where('last_seen_at', '<', cutoff)
            .orderBy('last_seen_at', 'asc')
            .limit(limit)
        )
        .executeTakeFirst();
      return {
        messages: Number(messages.numDeletedRows),
        rooms: Number(rooms.numDeletedRows),
        identities: Number(identities.numDeletedRows)
      };
    });
  }

  async function isWidgetAdmissionEnabled(): Promise<boolean> {
    const row = await db
      .selectFrom('widget_boundary_activation')
      .select(['widget_boundary_required', 'widget_admission_enabled'])
      .where('singleton', '=', true)
      .executeTakeFirst();
    return row?.widget_boundary_required === true && row.widget_admission_enabled === true;
  }

  return {
    claimKeyedRoom: (widgetKeyHash: string, now: number = Date.now()) => claimKeyedRoom(db, widgetKeyHash, now),
    isWidgetAdmissionEnabled,
    countEmptyRoomsForIp,
    countOwnedStaticRoomsForUser,
    countQuotaRoomsForIp,
    countRooms,
    createRoom,
    createRoomWithQuota,
    deleteRoom,
    getRoom,
    listAvatarKeys,
    listRoomsForOwner,
    markActiveTemporaryRoomsEmpty,
    deleteMeetRooms,
    markRoomActive,
    markRoomEmpty,
    pruneRooms,
    purgeDeleted,
    roomIdExists,
    resetEmptyRoomMediaRegion,
    switchRoomMediaRegion,
    swapRoomAvatar,
    updateRoom,
    updateRoomAvatar
  };
}

export type RoomRepository = ReturnType<typeof createRoomRepository>;
