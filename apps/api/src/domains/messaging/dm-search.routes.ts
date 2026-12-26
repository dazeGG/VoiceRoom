// Search over one's direct messages and a conversation's photos over HTTP.

import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { Failure } from '@voiceroom/shared/contracts/http';
import {
  DirectMediaPage,
  DirectMediaQuery,
  DirectSearchPage,
  DirectSearchQuery,
  PeerParams
} from '@voiceroom/shared/contracts/messages';
import type { ApiContext } from '../../app/context.ts';
import type { RateCheck } from '../../lib/rate-limit.ts';
import { failure, sendRateLimited } from '../../platform/http/http-kit.ts';
import type { DmSearchService } from './dm-search.service.ts';

const answers = <Success>(success: Success) => ({ 200: success, '4xx': Failure, '5xx': Failure });

export function registerDmSearchRoutes(
  root: FastifyInstance,
  ctx: ApiContext,
  { searches, limiter }: { searches: DmSearchService; limiter: RateCheck }
): void {
  const app = root.withTypeProvider<TypeBoxTypeProvider>();
  // A failure the services do not classify answers with the domain's own code.
  const config = { errorFallback: 'history_error' as const };

  async function signedIn(request: FastifyRequest, reply: FastifyReply): Promise<string | null> {
    reply.header('Cache-Control', 'no-store');
    const userId = (await ctx.resolveSession(request.raw))?.user?.id;
    if (userId) return userId;
    reply.code(401).send(failure('Authentication required', { code: 'authentication_required' }));
    return null;
  }

  app.get(
    '/api/dm/search',
    { config, schema: { querystring: DirectSearchQuery, response: answers(DirectSearchPage) } },
    async (request, reply) => {
      const userId = await signedIn(request, reply);
      if (!userId) return reply;
      const rate = limiter.check(userId);
      if (!rate.allowed) {
        return sendRateLimited(reply, {
          code: 'rate_limited',
          message: 'Слишком много запросов, попробуйте позже',
          retryAfterSeconds: rate.retryAfterSeconds
        });
      }
      return { ok: true as const, ...(await searches.search({ userId, ...request.query })) };
    }
  );

  app.get(
    '/api/dm/:userId/media',
    { config, schema: { params: PeerParams, querystring: DirectMediaQuery, response: answers(DirectMediaPage) } },
    async (request, reply) => {
      const userId = await signedIn(request, reply);
      if (!userId) return reply;
      const page = await searches.media({ userId, peerId: request.params.userId, cursor: request.query.cursor });
      return { ok: true as const, ...page };
    }
  );
}
