import type { IncomingHttpHeaders } from 'node:http';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import type { FastifyInstance } from 'fastify';
import { RoomIdParams } from '@voiceroom/shared/contracts/http';
import {
  RoomFailure,
  RoomMediaSettings,
  UpdateRoomMediaRegionBody,
  type RoomMediaProbe,
  type RoomMediaRegion
} from '@voiceroom/shared/contracts/rooms';
import { normalizePeerId, normalizeRoomId, normalizeSessionToken } from '@voiceroom/shared/validation';
import type { ApiContext } from '../../app/context.ts';
import { createFailureLimiter, type RateCheck } from '../../lib/rate-limit.ts';
import { tokensMatch } from '../../platform/crypto/tokens-match.ts';
import { failure } from '../../platform/http/http-kit.ts';
import type { RoomRepository } from './room.repository.ts';
import { roomAllowsSurface } from './room-surface.policy.ts';
import { roomBanned, type LiveRoom, type StoredRoom } from './room-views.ts';

type Assignment = Pick<RoomMediaSettings, 'region' | 'revision'>;

export interface RoomMediaRouteDeps {
  regions: readonly RoomMediaRegion[];
  /** Where every call starts; a switch lasts until the room is empty again. */
  defaultRegion: RoomMediaRegion;
  switchLimit: RateCheck;
  getRoom(roomId: string): Promise<LiveRoom | null>;
  findRoomBan(roomId: string, userId: string | null, ip: string): Promise<unknown>;
  switchRoomMediaRegion(input: Parameters<RoomRepository['switchRoomMediaRegion']>[0]): Promise<StoredRoom | null>;
  announceRoomUpdate(roomId: string, room: StoredRoom): unknown;
  probeRegion(region: RoomMediaRegion): Promise<void>;
  retireRoom(roomId: string, previous: Assignment): Promise<void>;
  probes?: readonly RoomMediaProbe[];
}

function readAssignment(room: StoredRoom): Assignment {
  return { region: room.mediaRegion ?? 'spb', revision: room.mediaRevision ?? 0 };
}

/**
 * A persistent room switches only for its owner. A temporary room has no
 * owner, so any peer connected to it may switch, guests included (they create
 * most temporary rooms). An account peer must be signed in as that account.
 */
function maySwitch(room: LiveRoom, userId: string | null, headers: IncomingHttpHeaders): boolean {
  if (room.isStatic) return Boolean(userId) && room.ownerId === userId;
  const peerId = normalizePeerId(headers['x-vr-peer-id']);
  const sessionToken = normalizeSessionToken(headers['x-vr-session-token']);
  if (!peerId || !sessionToken) return false;
  const peer = room.peers.get(peerId);
  if (!peer?.transport?.connection || !tokensMatch(peer.sessionToken, sessionToken)) return false;
  return peer.accountUserId ? peer.accountUserId === userId : true;
}

export function registerRoomMediaRoutes(root: FastifyInstance, ctx: ApiContext, deps: RoomMediaRouteDeps): void {
  const app = root.withTypeProvider<TypeBoxTypeProvider>();
  const options = {
    params: RoomIdParams,
    response: { 200: RoomMediaSettings, '4xx': RoomFailure, 503: RoomFailure }
  };
  const notFound = failure('Комната не найдена', { code: 'room_not_found' });
  const forbidden = failure('Недостаточно прав', { code: 'forbidden' });
  const unavailable = failure('Голосовой сервер недоступен', { code: 'room_media_unavailable' });
  const conflict = failure('Голосовой сервер уже изменился', { code: 'room_media_revision_conflict' });
  const limited = failure('Слишком много переключений голосового сервера', { code: 'room_media_switch_cooldown' });
  const cooldown = createFailureLimiter({ limit: 1, windowMs: 30_000 });
  const switching = new Set<string>();

  function settings(room: StoredRoom, canSwitch: boolean): RoomMediaSettings {
    return {
      ok: true,
      roomId: room.id,
      ...readAssignment(room),
      canSwitch,
      regions: [...deps.regions],
      probes: [...(deps.probes ?? [])]
    };
  }

  app.get('/api/rooms/:roomId/media-region', { schema: options }, async (request, reply) => {
    const roomId = normalizeRoomId(request.params.roomId);
    const room = roomId ? await deps.getRoom(roomId) : null;
    if (!room || !roomAllowsSurface(room, 'main')) return reply.code(404).send(notFound);
    const userId = (await ctx.resolveSession(request.raw))?.user?.id ?? null;
    if (await deps.findRoomBan(roomId, userId, ctx.clientIp(request.raw)))
      return reply.code(403).send(roomBanned(roomId));
    reply.header('Cache-Control', 'no-store');
    return settings(room, deps.regions.length > 1 && maySwitch(room, userId, request.headers));
  });

  app.patch(
    '/api/rooms/:roomId/media-region',
    { schema: { ...options, body: UpdateRoomMediaRegionBody } },
    async (request, reply) => {
      const roomId = normalizeRoomId(request.params.roomId);
      const room = roomId ? await deps.getRoom(roomId) : null;
      if (!room || !roomAllowsSurface(room, 'main')) return reply.code(404).send(notFound);
      const userId = (await ctx.resolveSession(request.raw))?.user?.id ?? null;
      if (await deps.findRoomBan(roomId, userId, ctx.clientIp(request.raw)))
        return reply.code(403).send(roomBanned(roomId));
      if (!maySwitch(room, userId, request.headers)) return reply.code(403).send(forbidden);

      const { region, revision } = request.body;
      const current = readAssignment(room);
      if (deps.regions.length < 2 || !deps.regions.includes(region)) return reply.code(503).send(unavailable);
      if (current.revision !== revision) return reply.code(409).send(conflict);
      if (current.region === region) return settings(room, true);
      const roomLimit = cooldown.status(roomId);
      if (!roomLimit.allowed)
        return reply.code(429).header('Retry-After', String(roomLimit.retryAfterSeconds)).send(limited);
      // Guests have no account to count against, so their limit follows the address.
      const userLimit = deps.switchLimit.check(userId ?? `ip:${ctx.clientIp(request.raw)}`);
      if (!userLimit.allowed)
        return reply.code(429).header('Retry-After', String(userLimit.retryAfterSeconds)).send(limited);
      try {
        await deps.probeRegion(region);
      } catch (err) {
        request.log.warn({ region, err }, 'media region probe failed');
        return reply.code(503).send(unavailable);
      }

      const fresh = await deps.getRoom(roomId);
      if (!fresh || !roomAllowsSurface(fresh, 'main')) return reply.code(404).send(notFound);
      if (!maySwitch(fresh, userId, request.headers)) return reply.code(403).send(forbidden);
      const freshLimit = cooldown.status(roomId);
      if (!freshLimit.allowed)
        return reply.code(429).header('Retry-After', String(freshLimit.retryAfterSeconds)).send(limited);
      if (switching.has(roomId)) return reply.code(409).send(conflict);
      switching.add(roomId);
      let updated: StoredRoom | null;
      try {
        updated = await deps.switchRoomMediaRegion({
          roomId,
          region,
          revision,
          ownerId: fresh.isStatic ? userId : null
        });
        if (updated) cooldown.recordFailure(roomId);
      } finally {
        switching.delete(roomId);
      }
      if (!updated) return reply.code(409).send(conflict);

      deps.announceRoomUpdate(roomId, updated);
      // Once the new generation is durable, an unavailable previous SFU cannot
      // prevent switching. Its admissions no longer pass the gate.
      void deps.retireRoom(roomId, current).catch((err: unknown) => {
        request.log.warn({ roomId, region: current.region, err }, 'previous media room retirement failed');
      });
      return settings(updated, true);
    }
  );
}
