import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import type { FastifyInstance } from 'fastify';
import { Type } from 'typebox';
import { Failure } from '@voiceroom/shared/contracts/http';
import { SiteAnalyticsIntake } from '@voiceroom/shared/contracts/metrics';
import type { ApiContext } from '../../app/context.ts';
import type { RateCheck } from '../../lib/rate-limit.ts';
import { DomainError } from '../../platform/http/domain-error.ts';
import { sendRateLimited } from '../../platform/http/http-kit.ts';
import type { createSiteCollection } from './site-collection.service.ts';

export function registerSiteCollectionRoutes(
  root: FastifyInstance,
  ctx: ApiContext,
  deps: { origin: string; collect: ReturnType<typeof createSiteCollection>; limiter: RateCheck }
): void {
  root.withTypeProvider<TypeBoxTypeProvider>().post(
    '/site-analytics/collect',
    {
      bodyLimit: 512,
      schema: { body: SiteAnalyticsIntake, response: { 204: Type.Null(), '4xx': Failure, '5xx': Failure } }
    },
    async (request, reply) => {
      if (!deps.collect) throw new DomainError('not_found', 404, 'Site collection is disabled');
      if (request.headers.origin !== deps.origin) {
        throw new DomainError('cross_origin_rejected', 403, 'Cross-origin request rejected');
      }
      if (request.headers.dnt === '1' || request.headers['sec-gpc'] === '1') return reply.code(204).send(null);
      const limit = deps.limiter.check(ctx.hashIp(ctx.clientIp(request.raw)));
      if (!limit.allowed) {
        return sendRateLimited(reply, {
          message: 'Too many requests',
          code: 'rate_limited',
          retryAfterSeconds: limit.retryAfterSeconds
        });
      }
      if (!(await deps.collect(request.body)))
        throw new DomainError('internal_error', 503, 'Site collection unavailable');
      return reply.code(204).send(null);
    }
  );
}
