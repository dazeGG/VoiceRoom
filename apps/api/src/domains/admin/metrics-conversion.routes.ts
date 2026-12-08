import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import type { FastifyInstance } from 'fastify';
import { Value } from 'typebox/value';
import { MetricsIntake } from '@voiceroom/shared/contracts/metrics';
import { Done, Failure } from '@voiceroom/shared/contracts/http';
import { normalizeRoomId } from '@voiceroom/shared/validation';
import type { ApiContext } from '../../app/context.ts';
import { createRateLimiter } from '../../lib/rate-limit.ts';
import type { Database } from '../../platform/db/kysely.ts';
import { sendRateLimited } from '../../platform/http/http-kit.ts';
import { metricsPerson, recordConversionIntake } from './metrics-conversion.repository.ts';

export function registerMetricsConversionRoutes(
  root: FastifyInstance,
  ctx: ApiContext,
  deps: { database(): Database | null; roomExists(roomId: string): Promise<boolean> }
) {
  const app = root.withTypeProvider<TypeBoxTypeProvider>();
  const limiter = createRateLimiter({ limit: 30, windowMs: 60_000, maxEntries: 10_000 });
  app.post(
    '/api/metrics/conversion',
    {
      // The global validator strips additional JSON fields. Reject them here so the
      // intake cannot silently accept URLs, referrers or other unneeded fields.
      validatorCompiler: () => (data: unknown) =>
        Value.Check(MetricsIntake, data) ? { value: data } : { error: new Error('Invalid conversion payload') },
      schema: { body: MetricsIntake, response: { 200: Done, '4xx': Failure } }
    },
    async (request, reply) => {
      const rate = limiter.check(ctx.clientIp(request.raw));
      if (!rate.allowed) {
        return sendRateLimited(reply, { ...rate, code: 'rate_limited', message: 'Too many requests' });
      }
      const db = deps.database();
      if (db) {
        const at = new Date();
        try {
          const session = await ctx.resolveSession(request.raw);
          const id = normalizeRoomId(request.body.roomId);
          const roomId = id && (await deps.roomExists(id)) ? id : '';
          await recordConversionIntake(
            db,
            metricsPerson(session?.user?.id ?? null, request.body.guestId),
            request.body,
            roomId,
            at
          );
        } catch {
          ctx.logger.warn('could not record conversion intake');
        }
      }
      return { ok: true as const };
    }
  );
}
