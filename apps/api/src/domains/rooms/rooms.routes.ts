// Rooms over HTTP: create, rename, delete, the public status card, the peer
// preview, the account's room list, and the read-only legacy /api/state.
// Error texts are the ones the web client already shows.

import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import type { FastifyInstance } from 'fastify';
import { Type } from 'typebox';
import { Done, RoomIdParams } from '@voiceroom/shared/contracts/http';
import {
  BookmarkRoomBody,
  CreateRoomBody,
  PeerState,
  PeerStateBody,
  RenameRoomBody,
  RoomCard,
  RoomCreated,
  RoomFailure,
  RoomList,
  RoomPeers,
  RoomStatus,
  RoomUnbookmarked,
  type RoomMediaRegion,
  type RoomCreationButton
} from '@voiceroom/shared/contracts/rooms';
import { cleanRoomName, normalizePeerId, normalizeRoomId, normalizeSessionToken } from '@voiceroom/shared/validation';
import { roomCapabilities } from './room-surface.policy.ts';
import type { ApiContext } from '../../app/context.ts';
import { failure, optionalJsonBody, type Failure } from '../../platform/http/http-kit.ts';
import {
  publicPeer,
  roomBanned,
  type LiveRoom,
  type LobbyRoom,
  type PresencePeer,
  type StoredRoom
} from './room-views.ts';
import { avatarUrl } from '../../lib/avatar-url.ts';
import type { RoomAccessRepository } from './room-access.repository.ts';
import type { OwnerCheck, RoomsService } from './rooms.service.ts';
import type { PowVerdict } from '../../lib/pow.ts';
import type { MetricsPerson } from '../admin/metrics-conversion.repository.ts';
import { metricsPerson } from '../admin/metrics-conversion.repository.ts';
import { tryMetricsCapture } from '../admin/metrics-capture.policy.ts';
import { roomCreationButton } from '../admin/metrics-room-creation.service.ts';
import type { RateCheck } from '../../lib/rate-limit.ts';

const answers = <Success>(success: Success) => ({ 200: success, '4xx': RoomFailure });

const OWNER_REFUSALS: Record<Exclude<OwnerCheck['status'], 'owner'>, { status: 401 | 403 | 404; body: Failure }> = {
  unauthenticated: { status: 401, body: failure('Требуется вход', { code: 'authentication_required' }) },
  not_found: { status: 404, body: failure('Комната не найдена', { code: 'room_not_found' }) },
  forbidden: { status: 403, body: failure('Недостаточно прав', { code: 'forbidden' }) }
};

/** The HTTP answer for a failed owner check (every room mutation starts with one). */
export function ownerRefusal(check: Exclude<OwnerCheck, { status: 'owner' }>) {
  return OWNER_REFUSALS[check.status];
}

const ROOM_NOT_FOUND = failure('Комната не найдена', { code: 'room_not_found' });
const STATIC_ROOM_NEEDS_LOGIN = failure('Требуется вход для создания постоянной комнаты', {
  code: 'static_room_requires_login'
});

type RoomListStore = Pick<
  RoomAccessRepository,
  'listVisibleRoomsForUser' | 'addRoomBookmarkForUser' | 'removeRoomBookmarkForUser'
>;

export interface RoomRoutesDeps {
  rooms: RoomsService;
  recordCreator?(roomId: string, person: MetricsPerson | null, at: Date): Promise<unknown>;
  recordCreation?(
    at: Date,
    button: RoomCreationButton | 'unknown',
    creator: 'account' | 'guest',
    room: 'permanent' | 'temporary'
  ): Promise<unknown>;
  store(): RoomListStore;
  getRoom(roomId: string): Promise<LiveRoom | null>;
  findRoomBan(roomId: string, userId: string | null | undefined, ip: string): Promise<unknown>;
  /** The roster peer whose session token matches, or null. */
  findAuthorizedPeer(roomId: string, peerId: string, sessionToken: string): PresencePeer | null;
  lobbyRoom(room: StoredRoom): LobbyRoom;
  invalidateRecipientCache(roomId: string): void;
  createLimiter: RateCheck;
  pow: { verify(ip: string, proof: unknown): PowVerdict };
  /** The keyed hash a room keeps of its creator's address (lib/ip-key.ts), never the address. */
  ipKeyOf(ip: string): string | null;
  maxRooms: number;
  maxRoomPeers: number;
  /** Where a new main room starts. Deployments without a second node stay in Petersburg. */
  defaultMediaRegion?: RoomMediaRegion;
}

function parseBoolean(value: unknown): boolean {
  return value === true || value === 'true' || value === 1 || value === '1';
}

// A session token identifies the logical peer, not the current transport, so
// HTTP state writes could let a superseded tab mutate its replacement. Peer
// state changes go over the WebSocket; /api/state only reads.
const LEGACY_STATE_MUTATION_FIELDS = [
  'name',
  'muted',
  'deafened',
  'screen',
  'screenAudio',
  'screenProfileId',
  'screenStreamId',
  'viewedScreenPeerId'
];

export function registerRoomRoutes(root: FastifyInstance, ctx: ApiContext, deps: RoomRoutesDeps): void {
  const app = root.withTypeProvider<TypeBoxTypeProvider>();
  const sessionUserId = async (raw: Parameters<ApiContext['resolveSession']>[0]) =>
    (await ctx.resolveSession(raw))?.user?.id ?? null;

  app.post(
    '/api/rooms',
    {
      preValidation: optionalJsonBody,
      schema: {
        // The client uses the enum, but an older server must accept future button values.
        body: Type.Object({ ...CreateRoomBody.properties, button: Type.Optional(Type.Unknown()) }),
        response: { 201: RoomCreated, '4xx': RoomFailure, 503: RoomFailure }
      }
    },
    async (request, reply) => {
      const clientIp = ctx.clientIp(request.raw);
      const rate = deps.createLimiter.check(clientIp);
      if (!rate.allowed) {
        return reply
          .code(429)
          .header('Retry-After', String(rate.retryAfterSeconds))
          .send(failure('Too many rooms created, try again later', { code: 'room_create_rate_limited' }));
      }
      const proof = deps.pow.verify(clientIp, request.body.proof);
      if (!proof.ok) return reply.code(proof.status).send(failure(proof.error, { code: proof.code }));

      const isStatic = parseBoolean(request.body.isStatic);
      // Persistent rooms belong to the account that creates them so they can be
      // listed back from any device; temporary rooms stay ownerless.
      const ownerId = isStatic ? await sessionUserId(request.raw) : null;
      if (isStatic && !ownerId) return reply.code(401).send(STATIC_ROOM_NEEDS_LOGIN);

      const created = await deps.rooms.createRoom({
        creatorIp: deps.ipKeyOf(clientIp) ?? '',
        isStatic,
        ownerId,
        name: cleanRoomName(request.body.name),
        mediaRegion: deps.defaultMediaRegion ?? 'spb'
      });
      if (created.status === 'auth_required') return reply.code(401).send(STATIC_ROOM_NEEDS_LOGIN);
      if (created.status === 'quota_exceeded') {
        return reply.code(429).send(
          isStatic
            ? failure('Можно владеть максимум 3 постоянными комнатами', { code: 'static_room_quota' })
            : failure('Too many temporary rooms waiting from this IP, reuse one or try later', {
                code: 'temporary_room_quota'
              })
        );
      }
      if (created.status !== 'created')
        return reply.code(503).send(failure('Room capacity is temporarily full', { code: 'room_full' }));

      const { room } = created;
      const release = deps.recordCreator && tryMetricsCapture();
      if (release || deps.recordCreation) {
        const at = new Date(room.createdAt);
        const actor = isStatic ? Promise.resolve(ownerId) : sessionUserId(request.raw);
        if (release) {
          void actor
            .then((account) => deps.recordCreator?.(room.id, metricsPerson(account, request.body.guestId), at))
            .catch(() => ctx.logger.warn('could not record room creator'))
            .finally(release);
        }
        if (deps.recordCreation) {
          void actor
            .then((account) =>
              deps.recordCreation?.(
                at,
                roomCreationButton(request.body.button),
                account ? 'account' : 'guest',
                room.isStatic ? 'permanent' : 'temporary'
              )
            )
            .catch(() => ctx.logger.warn('could not record room creation button'));
        }
      }
      return reply.code(201).send({
        ok: true as const,
        avatarUrl: null,
        createdAt: room.createdAt,
        maxRooms: deps.maxRooms,
        maxRoomPeers: deps.maxRoomPeers,
        isStatic: room.isStatic,
        name: room.name,
        owned: Boolean(room.ownerId),
        roomId: room.id
      });
    }
  );

  app.put(
    '/api/rooms/:roomId',
    {
      preValidation: optionalJsonBody,
      schema: {
        params: RoomIdParams,
        body: RenameRoomBody,
        response: answers(RoomCard)
      }
    },
    async (request, reply) => {
      const roomId: string = normalizeRoomId(request.params.roomId);
      const check = await deps.rooms.checkOwner(await sessionUserId(request.raw), roomId);
      if (check.status !== 'owner') {
        const refusal = ownerRefusal(check);
        return reply.code(refusal.status).send(refusal.body);
      }
      const name: string = request.body.name !== undefined ? cleanRoomName(request.body.name) : check.room.name;
      if (!name) return reply.code(400).send(failure('Дайте комнате название', { code: 'room_name_required' }));
      const renamed = await deps.rooms.rename(roomId, name);
      if (renamed.status === 'not_found') return reply.code(404).send(ROOM_NOT_FOUND);
      return { ok: true as const, room: renamed.room };
    }
  );

  app.delete(
    '/api/rooms/:roomId',
    {
      schema: { params: RoomIdParams, response: answers(Done) }
    },
    async (request, reply) => {
      const roomId: string = normalizeRoomId(request.params.roomId);
      const check = await deps.rooms.checkOwner(await sessionUserId(request.raw), roomId);
      if (check.status !== 'owner') {
        const refusal = ownerRefusal(check);
        return reply.code(refusal.status).send(refusal.body);
      }
      const removed = await deps.rooms.remove(roomId, request);
      if (removed.status === 'not_found') return reply.code(404).send(ROOM_NOT_FOUND);
      return { ok: true as const };
    }
  );

  app.get(
    '/api/rooms/:roomId',
    {
      schema: {
        params: RoomIdParams,
        response: { 200: RoomStatus, 404: RoomFailure }
      }
    },
    async (request, reply) => {
      const roomId: string = normalizeRoomId(request.params.roomId);
      const notFound = { ...failure('Room not found', { code: 'room_not_found' }), exists: false };
      if (!roomId) return reply.code(404).send(notFound);
      const room = await deps.getRoom(roomId);
      if (!room) return reply.code(404).send({ ...notFound, roomId });
      return {
        ok: true as const,
        avatarUrl: avatarUrl(room.avatarKey),
        capabilities: roomCapabilities('main', deps.maxRoomPeers),
        createdAt: room.createdAt,
        exists: true as const,
        ...(room.emptySince === undefined ? {} : { emptySince: room.emptySince }),
        isStatic: room.isStatic,
        maxRoomPeers: deps.maxRoomPeers,
        ...(room.mediaRegion !== undefined && { mediaRegion: room.mediaRegion }),
        ...(room.mediaRevision !== undefined && { mediaRevision: room.mediaRevision }),
        name: room.name,
        peers: room.peers.size,
        roomId
      };
    }
  );

  // Read-only snapshot of who is in a room: the lobby's preview of a room
  // before entering it. Creates no peer.
  app.get(
    '/api/rooms/:roomId/peers',
    {
      schema: {
        params: RoomIdParams,
        response: answers(RoomPeers)
      }
    },
    async (request, reply) => {
      const roomId: string = normalizeRoomId(request.params.roomId);
      const room = await deps.getRoom(roomId);
      if (!room) return reply.code(404).send({ ...failure('Room not found', { code: 'room_not_found' }), roomId });
      if (await deps.findRoomBan(roomId, await sessionUserId(request.raw), ctx.clientIp(request.raw))) {
        return reply.code(403).send(roomBanned(roomId));
      }
      return { ok: true as const, roomId, peers: Array.from(room.peers.values(), (peer) => publicPeer(peer, roomId)) };
    }
  );

  app.post(
    '/api/state',
    {
      preValidation: optionalJsonBody,
      schema: {
        body: PeerStateBody,
        response: answers(PeerState)
      }
    },
    async (request, reply) => {
      const { body } = request;
      const roomId: string = normalizeRoomId(body.roomId);
      const peerId: string = normalizePeerId(body.peerId);
      const sessionToken: string = normalizeSessionToken(body.sessionToken);
      if (roomId && !(await deps.getRoom(roomId))) return reply.code(404).send(ROOM_NOT_FOUND);

      // Moderation removes the peer before its next state read. Check the
      // request's own identity first so a banned client gets the stable ban
      // answer instead of the generic invalid-session one.
      if (await deps.findRoomBan(roomId, await sessionUserId(request.raw), ctx.clientIp(request.raw))) {
        return reply.code(403).send(roomBanned(roomId));
      }
      const peer = deps.findAuthorizedPeer(roomId, peerId, sessionToken);
      if (!peer) return reply.code(403).send(failure('Invalid peer session', { code: 'invalid_session' }));
      if (await deps.findRoomBan(roomId, peer.accountUserId, peer.ip || ''))
        return reply.code(403).send(roomBanned(roomId));

      if (LEGACY_STATE_MUTATION_FIELDS.some((field) => Object.hasOwn(body, field))) {
        return reply.code(409).send(
          failure('Peer state updates require the active WebSocket connection', {
            code: 'state_updates_require_websocket'
          })
        );
      }
      return { ok: true as const, peer: publicPeer(peer, roomId) };
    }
  );

  app.get(
    '/api/auth/rooms',
    {
      schema: {
        response: answers(RoomList)
      }
    },
    async (request, reply) => {
      const userId = await sessionUserId(request.raw);
      if (!userId) return reply.code(401).send(failure('Требуется вход', { code: 'authentication_required' }));
      const rooms = await deps.store().listVisibleRoomsForUser(userId);
      return { ok: true as const, rooms: rooms.map((room) => deps.lobbyRoom(room)) };
    }
  );

  app.post(
    '/api/auth/rooms',
    {
      preValidation: optionalJsonBody,
      schema: {
        body: BookmarkRoomBody,
        response: answers(RoomCard)
      }
    },
    async (request, reply) => {
      const userId = await sessionUserId(request.raw);
      if (!userId) return reply.code(401).send(failure('Требуется вход', { code: 'authentication_required' }));
      const { body } = request;
      const roomId: string = normalizeRoomId(body.roomId || body.code || body.roomCode);
      if (!roomId) return reply.code(400).send(failure('Неверный код комнаты', { code: 'invalid_room' }));

      const added = await deps.store().addRoomBookmarkForUser(userId, roomId);
      if (added.status === 'not_found') return reply.code(404).send(ROOM_NOT_FOUND);
      if (added.status === 'temporary_room')
        return reply
          .code(400)
          .send(failure('В список можно добавить только постоянную комнату', { code: 'room_not_static' }));
      deps.invalidateRecipientCache(roomId);
      return { ok: true as const, room: deps.lobbyRoom(added.room) };
    }
  );

  app.delete(
    '/api/auth/rooms/:roomId',
    {
      schema: {
        params: RoomIdParams,
        response: answers(RoomUnbookmarked)
      }
    },
    async (request, reply) => {
      const userId = await sessionUserId(request.raw);
      if (!userId) return reply.code(401).send(failure('Требуется вход', { code: 'authentication_required' }));
      const roomId: string = normalizeRoomId(request.params.roomId);
      if (!roomId) return reply.code(404).send(ROOM_NOT_FOUND);

      const result = await deps.store().removeRoomBookmarkForUser(userId, roomId);
      if (result.status === 'owner') {
        return reply.code(403).send(failure('Владелец управляет комнатой через настройки', { code: 'room_owner' }));
      }
      deps.invalidateRecipientCache(roomId);
      return { ok: true as const, removed: Boolean(result.removed) };
    }
  );
}
