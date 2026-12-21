// "How was the call?" over HTTP: anyone who was in a call answers, signed in
// or a guest; a platform administrator reads the answers.

import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { Value } from 'typebox/value';
import { Done, Failure } from '@voiceroom/shared/contracts/http';
import {
  AdminCallFeedbackPage,
  AdminCallFeedbackQuery,
  CALL_FEEDBACK_CONTEXT_MAX_BYTES,
  CallFeedbackBody,
  CallFeedbackContextBody,
  CallFeedbackReceipt
} from '@voiceroom/shared/contracts/feedback';
import type { ApiContext } from '../../app/context.ts';
import { failure } from '../../platform/http/http-kit.ts';
import type { CallFeedbackService } from './call-feedback.service.ts';
import type { RateCheck } from '../../lib/rate-limit.ts';
import type { IpKeyOf } from '../../lib/ip-key.ts';

const ADMIN_REQUIRED = failure('Platform administrator access required', { code: 'platform_admin_required' });
const TOO_MANY_ANSWERS = failure('Too many answers', { code: 'rate_limited' });
const CONTEXT_UNAVAILABLE = failure('Call feedback context unavailable', { code: 'not_found' });

export interface CallFeedbackRoutesDeps {
  feedback: Pick<CallFeedbackService, 'submit' | 'attachContext' | 'list'>;
  ipKeyOf: IpKeyOf;
  limiter: RateCheck;
  /** The staff member behind the admin-app session, or null with the 401 sent. */
  staffUserId(request: FastifyRequest, reply: FastifyReply): Promise<string | null>;
}

export function registerCallFeedbackRoutes(root: FastifyInstance, ctx: ApiContext, deps: CallFeedbackRoutesDeps): void {
  const app = root.withTypeProvider<TypeBoxTypeProvider>();

  app.post(
    '/api/feedback/calls',
    { schema: { body: CallFeedbackBody, response: { 201: CallFeedbackReceipt, '4xx': Failure } } },
    async (request, reply) => {
      const userId = (await ctx.resolveSession(request.raw))?.user?.id ?? null;
      // A guest has no account, so guests share their address's allowance.
      const rate = deps.limiter.check(userId ? `user:${userId}` : `ip:${ctx.clientIp(request.raw)}`);
      if (!rate.allowed)
        return reply.code(429).header('Retry-After', String(rate.retryAfterSeconds)).send(TOO_MANY_ANSWERS);
      const feedbackId = await deps.feedback.submit(userId, request.body);
      return reply.code(201).send({ ok: true as const, ...(feedbackId && { feedbackId }) });
    }
  );

  app.post(
    '/api/feedback/calls/context',
    {
      bodyLimit: CALL_FEEDBACK_CONTEXT_MAX_BYTES,
      validatorCompiler: () => (data: unknown) =>
        Value.Check(CallFeedbackContextBody, data)
          ? { value: data }
          : { error: new Error('Invalid diagnostic context') },
      schema: { body: CallFeedbackContextBody, response: { 200: Done, '4xx': Failure } }
    },
    async (request, reply) => {
      const userId = (await ctx.resolveSession(request.raw))?.user?.id ?? null;
      const ip = ctx.clientIp(request.raw);
      const rate = deps.limiter.check(userId ? `context:user:${userId}` : `context:ip:${ip}`);
      if (!rate.allowed)
        return reply.code(429).header('Retry-After', String(rate.retryAfterSeconds)).send(TOO_MANY_ANSWERS);
      const accepted = await deps.feedback.attachContext(userId, deps.ipKeyOf(ip) ?? '', request.body);
      if (!accepted) return reply.code(404).send(CONTEXT_UNAVAILABLE);
      return { ok: true as const };
    }
  );

  app.get(
    '/api/admin/feedback',
    { schema: { querystring: AdminCallFeedbackQuery, response: { 200: AdminCallFeedbackPage, '4xx': Failure } } },
    async (request, reply) => {
      const userId = await deps.staffUserId(request, reply);
      if (!userId) return reply;
      const page = await deps.feedback.list(userId, request.query);
      if (!page) return reply.code(403).send(ADMIN_REQUIRED);
      return { ok: true as const, ...page };
    }
  );
}
