// Friends, requests, blocks and ringing a friend into a room over HTTP.
// Texts and codes are the ones the web client shows.

import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { Done, Failure, IdParams, RoomIdParams, UserIdParams } from '@voiceroom/shared/contracts/http';
import {
  BlockApplied,
  BlockBody,
  BlockList,
  FriendList,
  FriendRequestAnswered,
  FriendRequests,
  FriendRequestSent,
  FriendSearch,
  FriendSearchQuery,
  PairSummaryAnswer,
  RingBody,
  SendFriendRequestBody
} from '@voiceroom/shared/contracts/social';
import { normalizeLogin, normalizeRoomId } from '@voiceroom/shared/validation';
import type { ApiContext } from '../../app/context.ts';
import { failure, optionalJsonBody, sendRateLimited } from '../../platform/http/http-kit.ts';
import { cleanUuid } from '../messaging/message-input.ts';
import type { FriendsService } from './friends.service.ts';
import type { SocialUser } from './social-views.ts';
import type { RateCheck } from '../../lib/rate-limit.ts';

const answers = <Success>(success: Success) => ({ 200: success, '4xx': Failure });
const REQUEST_NOT_FOUND = failure('Заявка не найдена', { code: 'friend_request_not_found' });
const USER_NOT_FOUND = failure('Пользователь не найден', { code: 'user_not_found' });
const CANNOT_BLOCK = failure('Нельзя заблокировать этого пользователя', { code: 'cannot_block_user' });

export interface FriendsRoutesDeps {
  friends: FriendsService;
  requestLimiter: RateCheck;
  searchLimiter: RateCheck;
}

export function registerFriendsRoutes(
  root: FastifyInstance,
  ctx: ApiContext,
  { friends, requestLimiter, searchLimiter }: FriendsRoutesDeps
): void {
  const app = root.withTypeProvider<TypeBoxTypeProvider>();

  async function signedIn(request: FastifyRequest, reply: FastifyReply): Promise<SocialUser | null> {
    const user = (await ctx.resolveSession(request.raw))?.user;
    if (user) return user;
    reply.code(401).send(failure('Требуется вход', { code: 'authentication_required' }));
    return null;
  }

  app.get('/api/friends', { schema: { response: answers(FriendList) } }, async (request, reply) => {
    const user = await signedIn(request, reply);
    if (!user) return reply;
    return { ok: true as const, ...(await friends.list(user.id)) };
  });

  app.get(
    '/api/friends/search',
    {
      schema: { querystring: FriendSearchQuery, response: answers(FriendSearch) }
    },
    async (request, reply) => {
      const user = await signedIn(request, reply);
      if (!user) return reply;
      const rate = searchLimiter.check(user.id);
      if (!rate.allowed) {
        return sendRateLimited(reply, {
          code: 'rate_limited',
          message: 'Слишком много запросов, попробуйте позже',
          retryAfterSeconds: rate.retryAfterSeconds
        });
      }
      return { ok: true as const, results: await friends.search(user.id, request.query.q || '') };
    }
  );

  app.get('/api/friends/requests', { schema: { response: answers(FriendRequests) } }, async (request, reply) => {
    const user = await signedIn(request, reply);
    if (!user) return reply;
    return { ok: true as const, ...(await friends.requests(user.id)) };
  });

  app.post(
    '/api/friends/requests',
    {
      preValidation: optionalJsonBody,
      schema: {
        body: SendFriendRequestBody,
        response: { 200: FriendRequestSent, 201: FriendRequestSent, '4xx': Failure }
      }
    },
    async (request, reply) => {
      const user = await signedIn(request, reply);
      if (!user) return reply;
      const rate = requestLimiter.check(user.id);
      if (!rate.allowed) {
        return reply
          .code(429)
          .header('Retry-After', String(rate.retryAfterSeconds))
          .send({
            ...failure('Слишком много заявок, попробуйте позже', { code: 'friend_request_rate_limited' }),
            retryAfterSeconds: rate.retryAfterSeconds
          });
      }
      const { body } = request;
      const userId = cleanUuid(body.userId || body.addresseeUserId || '');
      const login: string = normalizeLogin(body.login || body.handle || '');
      if (!userId && !login) return reply.code(400).send(failure('Неверный пользователь', { code: 'invalid_user' }));

      const result = await friends.sendRequest(user, { userId, login });
      switch (result.status) {
        case 'not_found':
          return reply.code(404).send(USER_NOT_FOUND);
        case 'self':
          return reply.code(400).send(failure('Нельзя добавить себя', { code: 'cannot_befriend_self' }));
        case 'blocked':
          return reply.code(403).send(failure('Заявку отправить нельзя', { code: 'friend_request_refused' }));
        case 'sent':
          return reply.code(201).send({ ok: true as const, status: 'sent', user: result.user });
        default:
          return { ok: true as const, status: result.status, user: result.user };
      }
    }
  );

  for (const action of ['accept', 'decline'] as const) {
    app.post(
      `/api/friends/requests/:id/${action}`,
      { schema: { params: IdParams, response: answers(FriendRequestAnswered) } },
      async (request, reply) => {
        const user = await signedIn(request, reply);
        if (!user) return reply;
        const id = cleanUuid(request.params.id);
        if (!id) return reply.code(404).send(REQUEST_NOT_FOUND);
        const result = await friends.respond(user, id, action);
        if (result.status === 'not_found') return reply.code(404).send(REQUEST_NOT_FOUND);
        if (result.status === 'blocked')
          return reply.code(409).send(failure('Заявка больше недоступна', { code: 'relationship_blocked' }));
        if (result.status === 'accepted') return { ok: true as const, status: 'accepted' as const, user: result.user };
        return { ok: true as const, status: 'declined' as const };
      }
    );
  }

  app.delete(
    '/api/friends/requests/:id',
    { schema: { params: IdParams, response: answers(Done) } },
    async (request, reply) => {
      const user = await signedIn(request, reply);
      if (!user) return reply;
      const id = cleanUuid(request.params.id);
      if (!id || (await friends.cancel(user.id, id)).status === 'not_found')
        return reply.code(404).send(REQUEST_NOT_FOUND);
      return { ok: true as const };
    }
  );

  // Registered before /api/friends/:userId so the literal segment wins the match.
  app.get('/api/blocks', { schema: { response: answers(BlockList) } }, async (request, reply) => {
    const user = await signedIn(request, reply);
    if (!user) return reply;
    return { ok: true as const, ...(await friends.blocked(user.id)) };
  });

  app.put(
    '/api/blocks/:userId',
    {
      preValidation: optionalJsonBody,
      schema: { params: UserIdParams, body: BlockBody, response: answers(BlockApplied) }
    },
    async (request, reply) => {
      const user = await signedIn(request, reply);
      if (!user) return reply;
      const id = cleanUuid(request.params.userId);
      if (!id || id === user.id) return reply.code(400).send(CANNOT_BLOCK);
      const result = await friends.block(user.id, id, request.body.deleteConversation);
      if (result.status === 'not_found') return reply.code(404).send(USER_NOT_FOUND);
      if (result.status === 'invalid') return reply.code(400).send(CANNOT_BLOCK);
      return { ok: true as const, status: result.result };
    }
  );

  app.delete(
    '/api/blocks/:userId',
    { schema: { params: UserIdParams, response: answers(Done) } },
    async (request, reply) => {
      const user = await signedIn(request, reply);
      if (!user) return reply;
      const id = cleanUuid(request.params.userId);
      if (!id) return reply.code(404).send(USER_NOT_FOUND);
      if ((await friends.unblock(user.id, id)).status === 'not_found')
        return reply.code(404).send(failure('Пользователь не заблокирован', { code: 'user_not_blocked' }));
      return { ok: true as const };
    }
  );

  app.get(
    '/api/friends/:userId/together',
    { schema: { params: UserIdParams, response: answers(PairSummaryAnswer) } },
    async (request, reply) => {
      const user = await signedIn(request, reply);
      if (!user) return reply;
      const id = cleanUuid(request.params.userId);
      const result = id ? await friends.together(user.id, id) : null;
      if (!result || result.status === 'not_found') return reply.code(404).send(USER_NOT_FOUND);
      return { ok: true as const, together: result.together };
    }
  );

  app.delete(
    '/api/friends/:userId',
    { schema: { params: UserIdParams, response: answers(Done) } },
    async (request, reply) => {
      const user = await signedIn(request, reply);
      if (!user) return reply;
      const id = cleanUuid(request.params.userId);
      if (!id || (await friends.remove(user.id, id)).status === 'not_found')
        return reply.code(404).send(failure('Друг не найден', { code: 'friend_not_found' }));
      return { ok: true as const };
    }
  );

  app.post(
    '/api/rooms/:roomId/ring',
    {
      preValidation: optionalJsonBody,
      schema: {
        params: RoomIdParams,
        body: RingBody,
        response: answers(Done)
      }
    },
    async (request, reply) => {
      const user = await signedIn(request, reply);
      if (!user) return reply;
      const roomId: string = normalizeRoomId(request.params.roomId);
      const targetUserId = cleanUuid(request.body.userId);
      if (!roomId || !targetUserId || targetUserId === user.id)
        return reply.code(400).send(failure('Invalid ring target', { code: 'invalid_ring_target' }));
      const result = await friends.ring(user, roomId, targetUserId);
      switch (result.status) {
        case 'calls_closed':
          return reply
            .code(403)
            .send(failure('Recipient does not accept calls from this account', { code: 'calls_closed' }));
        case 'blocked':
          return reply.code(403).send(failure('Invite is unavailable', { code: 'relationship_blocked' }));
        case 'account_deleted':
          return reply.code(403).send(failure('Invite is unavailable', { code: 'account_deleted' }));
        case 'rate_limited':
          return reply
            .code(429)
            .header('Retry-After', String(result.retryAfterSeconds))
            .send({
              ...failure('Invite cooldown', { code: 'invite_cooldown' }),
              retryAfterSeconds: result.retryAfterSeconds
            });
        case 'room_not_found':
          return reply.code(404).send(failure('Room not found', { code: 'room_not_found' }));
        case 'request_conflict':
          return reply.code(409).send(failure('Request key conflict', { code: 'idempotency_conflict' }));
        case 'rung':
          return { ok: true as const };
      }
    }
  );
}
