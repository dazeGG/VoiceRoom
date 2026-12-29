// Direct messages over HTTP. Texts and codes are the ones the web client shows.

import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { Type } from 'typebox';
import { Done } from '@voiceroom/shared/contracts/http';
import {
  ConversationList,
  DirectMessageAnswer,
  DirectMessageParams,
  DirectRead,
  DirectThread,
  EditDirectMessageBody,
  InviteAnswerBody,
  MessageDeleted,
  MessageFailure,
  PeerParams,
  ReadBody,
  SendDirectMessageBody
} from '@voiceroom/shared/contracts/messages';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { ApiContext } from '../../app/context.ts';
import { failure, optionalJsonBody } from '../../platform/http/http-kit.ts';
import type { SocialUser } from '../social/social-views.ts';
import type { DirectMessagesService } from './direct-messages.service.ts';
import { cleanUuid, requestIdempotencyKey } from './message-input.ts';

const answers = <Success>(success: Success) => ({ 200: success, '4xx': MessageFailure, 503: MessageFailure });
const THREAD_NOT_FOUND = failure('Диалог не найден', { code: 'thread_not_found' });
const MESSAGE_NOT_FOUND = failure('Сообщение не найдено', { code: 'message_not_found' });
const EMPTY_MESSAGE = failure('Пустое сообщение', { code: 'empty_message' });
const VoiceParams = Type.Object({ userId: Type.String(), attachmentId: Type.String() });

function tooMany(reply: FastifyReply, retryAfterSeconds: number) {
  return reply
    .code(429)
    .header('Retry-After', String(retryAfterSeconds))
    .send({
      ...failure('Слишком много сообщений, попробуйте позже', { code: 'message_rate_limited' }),
      retryAfterSeconds
    });
}

export function registerDirectMessageRoutes(
  root: FastifyInstance,
  ctx: ApiContext,
  dms: DirectMessagesService,
  deleteConversation: (userId: string, peerId: string) => Promise<void>
): void {
  const app = root.withTypeProvider<TypeBoxTypeProvider>();

  async function signedIn(request: FastifyRequest, reply: FastifyReply): Promise<SocialUser | null> {
    const user = (await ctx.resolveSession(request.raw))?.user;
    if (user) return user;
    reply.code(401).send(failure('Требуется вход', { code: 'authentication_required' }));
    return null;
  }

  app.get('/api/dm/conversations', { schema: { response: answers(ConversationList) } }, async (request, reply) => {
    const user = await signedIn(request, reply);
    if (!user) return reply;
    return { ok: true as const, conversations: await dms.listConversations(user.id) };
  });

  app.delete(
    '/api/dm/:userId',
    { schema: { params: PeerParams, response: { 204: Type.Null(), '4xx': MessageFailure } } },
    async (request, reply) => {
      const user = await signedIn(request, reply);
      if (!user) return reply;
      const peerId = cleanUuid(request.params.userId);
      if (!peerId || peerId === user.id) return reply.code(404).send(THREAD_NOT_FOUND);
      await deleteConversation(user.id, peerId);
      return reply.code(204).send(null);
    }
  );

  app.get(
    '/api/dm/:userId',
    { schema: { params: PeerParams, response: answers(DirectThread) } },
    async (request, reply) => {
      const user = await signedIn(request, reply);
      if (!user) return reply;
      const peerId = cleanUuid(request.params.userId);
      if (!peerId || peerId === user.id) return reply.code(404).send(THREAD_NOT_FOUND);
      const result = await dms.thread(user, peerId);
      if (result.status === 'user_not_found')
        return reply.code(404).send(failure('Пользователь не найден', { code: 'user_not_found' }));
      const { peer, messages, muted, isFriend, canMessage, messageReason, canCall } = result;
      return { ok: true as const, peer, messages, muted, isFriend, canMessage, messageReason, canCall };
    }
  );

  app.post(
    '/api/dm/:userId',
    {
      preValidation: optionalJsonBody,
      schema: {
        params: PeerParams,
        body: SendDirectMessageBody,
        response: { ...answers(DirectMessageAnswer), 201: DirectMessageAnswer }
      }
    },
    async (request, reply) => {
      const user = await signedIn(request, reply);
      if (!user) return reply;
      const recipientId = cleanUuid(request.params.userId);
      if (!recipientId || recipientId === user.id) return reply.code(404).send(THREAD_NOT_FOUND);
      const { body } = request;
      const { replyTo } = body;
      const result = await dms.send(user, recipientId, {
        text: body.text,
        attachmentIds: body.attachmentIds,
        replyTo,
        replyToMessageId: replyTo == null ? '' : cleanUuid(replyTo?.messageId),
        idempotencyKey: requestIdempotencyKey(request.raw, body)
      });
      switch (result.status) {
        case 'rate_limited':
          return tooMany(reply, result.retryAfterSeconds);
        case 'invalid_attachments':
          return reply.code(400).send(failure('Invalid attachments', { code: 'invalid_attachments' }));
        case 'reply_unavailable':
          return reply.code(409).send(failure('Reply target is unavailable', { code: 'reply_unavailable' }));
        case 'empty':
          return reply.code(400).send(EMPTY_MESSAGE);
        case 'media_unavailable':
          return reply.code(503).send(failure('Media uploads are unavailable', { code: 'media_uploads_disabled' }));
        case 'sent':
          return reply.code(201).send({ ok: true as const, message: result.message });
      }
    }
  );

  app.post(
    '/api/dm/:userId/invites/:messageId/respond',
    {
      preValidation: optionalJsonBody,
      schema: {
        params: DirectMessageParams,
        body: InviteAnswerBody,
        response: answers(DirectMessageAnswer)
      }
    },
    async (request, reply) => {
      const user = await signedIn(request, reply);
      if (!user) return reply;
      const peerId = cleanUuid(request.params.userId);
      if (!peerId) return reply.code(404).send(THREAD_NOT_FOUND);
      const { action: requested } = request.body;
      const action = requested === 'accept' ? 'accepted' : requested === 'decline' ? 'declined' : null;
      if (!action) return reply.code(400).send(failure('Неверное действие', { code: 'invalid_action' }));
      const result = await dms.respondInvite(user, peerId, request.params.messageId, action);
      switch (result.status) {
        case 'not_found':
          return reply.code(404).send(failure('Приглашение не найдено', { code: 'invite_not_found' }));
        case 'not_invited':
          return reply.code(403).send(failure('Отвечать может только приглашённый', { code: 'not_invited' }));
        case 'room_gone':
          return reply.code(410).send(failure('Комната больше не существует', { code: 'room_gone' }));
        case 'already_answered':
          return reply.code(409).send(failure('Приглашение уже обработано', { code: 'invite_already_answered' }));
        case 'answered':
          return { ok: true as const, message: result.message };
      }
    }
  );

  app.post(
    '/api/dm/:userId/read',
    {
      preValidation: optionalJsonBody,
      schema: { params: PeerParams, body: ReadBody, response: answers(DirectRead) }
    },
    async (request, reply) => {
      const user = await signedIn(request, reply);
      if (!user) return reply;
      const peerId = cleanUuid(request.params.userId);
      if (!peerId) return reply.code(404).send(THREAD_NOT_FOUND);
      const result = await dms.markRead(user.id, peerId, request.body.cursor);
      return { ok: true as const, ...result.result };
    }
  );

  app.post(
    '/api/dm/:userId/voice/:attachmentId/listened',
    { schema: { params: VoiceParams, response: answers(Done) } },
    async (request, reply) => {
      const user = await signedIn(request, reply);
      if (!user) return reply;
      const peerId = cleanUuid(request.params.userId);
      const attachmentId = cleanUuid(request.params.attachmentId);
      // One answer for every refusal, so it says nothing about what exists.
      if (!peerId || !attachmentId) return reply.code(404).send(MESSAGE_NOT_FOUND);
      const result = await dms.listenVoice(user.id, peerId, attachmentId);
      if (result.status === 'not_found') return reply.code(404).send(MESSAGE_NOT_FOUND);
      return { ok: true as const };
    }
  );

  app.patch(
    '/api/dm/:userId/messages/:messageId',
    {
      preValidation: optionalJsonBody,
      schema: { params: DirectMessageParams, body: EditDirectMessageBody, response: answers(DirectMessageAnswer) }
    },
    async (request, reply) => {
      const user = await signedIn(request, reply);
      if (!user) return reply;
      const peerId = cleanUuid(request.params.userId);
      if (!peerId) return reply.code(404).send(THREAD_NOT_FOUND);
      const result = await dms.edit(user.id, peerId, request.params.messageId, request.body.text);
      switch (result.status) {
        case 'empty':
          return reply.code(400).send(EMPTY_MESSAGE);
        case 'not_found':
          return reply.code(404).send(MESSAGE_NOT_FOUND);
        case 'not_sender':
          return reply
            .code(403)
            .send(failure('Можно редактировать только свои сообщения', { code: 'message_edit_forbidden' }));
        case 'invitation':
          return reply.code(403).send(failure('Приглашение нельзя редактировать', { code: 'invite_not_editable' }));
        case 'rate_limited':
          return tooMany(reply, result.retryAfterSeconds);
        case 'edited':
          return { ok: true as const, message: result.message };
      }
    }
  );

  app.delete(
    '/api/dm/:userId/messages/:messageId',
    { schema: { params: DirectMessageParams, response: answers(MessageDeleted) } },
    async (request, reply) => {
      const user = await signedIn(request, reply);
      if (!user) return reply;
      const peerId = cleanUuid(request.params.userId);
      if (!peerId) return reply.code(404).send(THREAD_NOT_FOUND);
      const result = await dms.remove(user.id, peerId, request.params.messageId);
      if (result.status === 'not_found') return reply.code(404).send(MESSAGE_NOT_FOUND);
      if (result.status === 'not_sender')
        return reply
          .code(403)
          .send(failure('Можно удалять только свои сообщения', { code: 'message_delete_forbidden' }));
      return { ok: true as const, deleted: true as const };
    }
  );
}
