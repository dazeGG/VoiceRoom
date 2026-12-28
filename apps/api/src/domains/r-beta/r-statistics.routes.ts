// POST /api/metrics/r: anonymous statistics from VoiceRoom R. The route reads no
// cookie, no authorization and no session; the address only keys an in-memory
// limiter, hashed, and is never stored or logged.

import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import type { FastifyInstance } from 'fastify';
import { Value } from 'typebox/value';
import { Done, Failure } from '@voiceroom/shared/contracts/http';
import { RStatisticsReport } from '@voiceroom/shared/contracts/r-beta';
import type { ApiContext } from '../../app/context.ts';
import { createRateLimiter } from '../../lib/rate-limit.ts';
import { DomainError } from '../../platform/http/domain-error.ts';
import { sendRateLimited } from '../../platform/http/http-kit.ts';
import { isReportableDay, utcDate } from './r-statistics.policy.ts';
import type { RStatisticsRepository } from './r-statistics.repository.ts';

export const R_STATISTICS_BODY_LIMIT = 16 * 1024;

// Names go into PostgreSQL, which refuses a NUL; none of the others belongs in a name either.
function hasControlCharacter(value: unknown): boolean {
  if (typeof value === 'string') return /\p{Cc}/u.test(value);
  if (typeof value !== 'object' || value === null) return false;
  return Object.values(value).some(hasControlCharacter);
}

export function registerRStatisticsRoutes(
  root: FastifyInstance,
  ctx: Pick<ApiContext, 'clientIp' | 'logger'>,
  deps: { repository(): RStatisticsRepository | null; addressKey(ip: string): string | null; now?: () => number }
): void {
  const app = root.withTypeProvider<TypeBoxTypeProvider>();
  // An app reports once a day, with at most two weeks of backlog.
  const limiter = createRateLimiter({ limit: 60, windowMs: 60 * 60_000, maxEntries: 10_000 });
  const now = deps.now ?? Date.now;

  app.post(
    '/api/metrics/r',
    {
      bodyLimit: R_STATISTICS_BODY_LIMIT,
      config: { anonymous: true },
      // Refuse unexpected fields instead of letting the global validator strip them.
      validatorCompiler: () => (data: unknown) =>
        Value.Check(RStatisticsReport, data) && !hasControlCharacter(data)
          ? { value: data }
          : { error: new Error('Invalid statistics report') },
      onRequest: async (request, reply) => {
        const rate = limiter.check(deps.addressKey(ctx.clientIp(request.raw)) ?? 'unknown');
        if (!rate.allowed)
          return sendRateLimited(reply, { ...rate, code: 'rate_limited', message: 'Too many requests' });
      },
      schema: { body: RStatisticsReport, response: { 200: Done, '4xx': Failure, '5xx': Failure } }
    },
    async (request) => {
      const at = now();
      if (!isReportableDay(request.body.day, at))
        throw new DomainError('invalid_request', 400, 'Invalid statistics day');
      const repository = deps.repository();
      if (!repository) throw new DomainError('internal_error', 503, 'Statistics unavailable');
      try {
        await repository.save(request.body, utcDate(at));
      } catch {
        // A database error quotes the row it refused, so it is not logged.
        ctx.logger.warn('could not store a VoiceRoom R statistics report');
        throw new DomainError('internal_error', 503, 'Statistics unavailable');
      }
      return { ok: true as const };
    }
  );
}
