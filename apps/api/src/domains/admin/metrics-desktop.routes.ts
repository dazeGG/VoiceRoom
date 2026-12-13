import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import type { IncomingMessage } from 'node:http';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { TSchema } from 'typebox';
import { Value } from 'typebox/value';
import { isDesktopAppUserAgent } from '@voiceroom/shared/account-security';
import {
  DESKTOP_ACTIVATION_RETRY_STATUS,
  DESKTOP_LIFECYCLE_MAX_DELAY_MS,
  DesktopActivation,
  DesktopLifecycleFact
} from '@voiceroom/shared/contracts/desktop-telemetry';
import { Done, Failure } from '@voiceroom/shared/contracts/http';
import type { ApiContext } from '../../app/context.ts';
import { createRateLimiter } from '../../lib/rate-limit.ts';
import type { Database, DatabaseTransaction } from '../../platform/db/kysely.ts';
import { DomainError } from '../../platform/http/domain-error.ts';
import { sendRateLimited } from '../../platform/http/http-kit.ts';
import { hasValidSameOrigin } from '../../platform/http/origin-guard.mts';
import { hashSessionToken } from '../account/user-records.ts';
import { recordDesktopActivation, recordDesktopFact, writeDesktop } from './metrics-desktop.repository.ts';
import { tryMetricsCapture } from './metrics-capture.policy.ts';

export function registerMetricsDesktopRoutes(
  root: FastifyInstance,
  ctx: ApiContext,
  deps: {
    database(): Database | null;
    addressKey(ip: string): string | null;
    sessionToken(req: IncomingMessage): string | null | undefined;
    origin: string;
    now?: () => number;
  }
) {
  const app = root.withTypeProvider<TypeBoxTypeProvider>();
  const limiter = createRateLimiter({ limit: 120, windowMs: 60_000, maxEntries: 10_000 });
  const now = deps.now ?? Date.now;
  const options = <Body extends TSchema>(body: Body) => ({
    bodyLimit: 1024,
    // Keep unexpected fields out even with Fastify's global JSON field stripping.
    validatorCompiler: () => (data: unknown) =>
      Value.Check(body, data) ? { value: data } : { error: new Error('Invalid desktop metrics payload') },
    schema: { body, response: { 200: Done, '4xx': Failure, '5xx': Failure } }
  });

  async function capture(
    request: FastifyRequest,
    reply: FastifyReply,
    run: (trx: DatabaseTransaction, addressKey: string) => Promise<void>
  ) {
    reply.header('Cache-Control', 'no-store');
    const addressKey = deps.addressKey(ctx.clientIp(request.raw)) ?? 'unknown';
    const rate = limiter.check(addressKey);
    if (!rate.allowed) return sendRateLimited(reply, { ...rate, code: 'rate_limited', message: 'Too many requests' });
    const db = deps.database();
    const release = db && tryMetricsCapture();
    if (db && release) {
      try {
        if (await writeDesktop(db, (trx) => run(trx, addressKey))) return { ok: true as const };
      } catch (error) {
        if (error instanceof DomainError) throw error;
        ctx.logger.warn('could not record desktop metrics intake');
      } finally {
        release();
      }
    }
    throw new DomainError('internal_error', 503, 'Desktop metrics intake unavailable');
  }

  app.post('/api/metrics/desktop/lifecycle', options(DesktopLifecycleFact), (request, reply) => {
    const at = new Date(request.body.at);
    const nowAt = new Date(now());
    if (
      !Number.isFinite(+at) ||
      at.toISOString() !== request.body.at ||
      +at > +nowAt + 5 * 60_000 ||
      +at < +nowAt - DESKTOP_LIFECYCLE_MAX_DELAY_MS
    )
      throw new DomainError('invalid_request', 400, 'Invalid desktop fact time');
    return capture(request, reply, (trx, addressKey) => recordDesktopFact(trx, request.body, at, nowAt, addressKey));
  });

  app.post('/api/metrics/desktop/activation', options(DesktopActivation), (request, reply) =>
    capture(request, reply, async (trx) => {
      const { origin, 'user-agent': agent } = request.headers;
      if (origin !== deps.origin || !hasValidSameOrigin(request.raw) || !isDesktopAppUserAgent(agent))
        throw new DomainError('cross_origin_rejected', 403, 'Desktop bridge required');
      const token = deps.sessionToken(request.raw);
      const status =
        token &&
        (await recordDesktopActivation(trx, request.body.installationId, hashSessionToken(token), new Date(now())));
      if (!status || status === 'unauthenticated')
        throw new DomainError('authentication_required', 401, 'Recent Desktop sign-in required');
      if (status === 'awaiting_launch')
        throw new DomainError(
          'internal_error',
          DESKTOP_ACTIVATION_RETRY_STATUS,
          'Desktop first launch has not been received'
        );
    })
  );
}
