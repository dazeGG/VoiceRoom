// Operational routes: health, metrics, the room-creation proof-of-work
// challenge, the desktop release manifest and browser log intake. Response
// shapes are the contracts in @voiceroom/shared/contracts/ops.

import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import type { FastifyInstance } from 'fastify';
import { Failure } from '@voiceroom/shared/contracts/http';
import { ClientDesktopTelemetry } from '@voiceroom/shared/contracts/desktop-telemetry';
import { Type } from 'typebox';
import { ClientLogsAccepted, ClientVital, DesktopRelease, PowChallenge } from '@voiceroom/shared/contracts/ops';
import type { ApiContext } from '../../app/context.ts';
import { failure } from '../../platform/http/http-kit.ts';
import { LOG_EVENTS } from '../../lib/log-events.ts';
import { recordDesktopTelemetry, recordWebVital } from '../../lib/metrics.ts';
import { CLIENT_LOG_LIMITS, normalizeClientLogBatch } from '../../lib/client-log-intake.ts';
import type { DesktopReleaseService } from './desktop-release.service.ts';
import type { RateCheck } from '../../lib/rate-limit.ts';
import { registerHealthRoutes } from './health.routes.ts';

export interface OpsRouteDeps {
  livekitEnabled(): boolean;
  /** Prometheus exposition text for /api/metrics (Caddy restricts who can read it). */
  renderMetrics(): string;
  pow: { prune(): void; createChallenge(ip: string, now: number): string | null };
  powDifficulty: number;
  powTtlMs: number;
  clientLogs: { enabled: boolean; limiter: RateCheck };
  clientVitals: RateCheck;
  desktopRelease: DesktopReleaseService;
}

export function registerOpsRoutes(root: FastifyInstance, ctx: ApiContext, deps: OpsRouteDeps): void {
  const app = root.withTypeProvider<TypeBoxTypeProvider>();

  registerHealthRoutes(app, deps);

  app.get('/api/metrics', async (_request, reply) => {
    return reply.header('Content-Type', 'text/plain; version=0.0.4; charset=utf-8').send(deps.renderMetrics());
  });

  app.get('/api/pow-challenge', { schema: { response: { 200: PowChallenge } } }, async (request) => {
    deps.pow.prune();
    const now = Date.now();
    // Null only without a difficulty.
    const challenge = deps.powDifficulty > 0 ? deps.pow.createChallenge(ctx.clientIp(request.raw), now) : null;
    if (!challenge) return { ok: true as const, required: false as const };
    return {
      ok: true as const,
      algorithm: 'sha256' as const,
      challenge,
      difficulty: deps.powDifficulty,
      expiresAt: now + deps.powTtlMs,
      required: true as const
    };
  });

  app.get(
    '/api/desktop/latest',
    { schema: { response: { 200: DesktopRelease, 502: Failure } } },
    async (_request, reply) => {
      const result = await deps.desktopRelease.latest();
      if (result.status !== 'ok')
        return reply
          .code(502)
          .send(failure('Не удалось получить данные о релизе', { code: 'desktop_release_unavailable' }));
      return reply.header('Cache-Control', result.cacheControl).send({ ok: true as const, ...result.release });
    }
  );

  const clientMetricsAllowed = (ip: string) => deps.clientVitals.check(`client-vitals:${ip}`).allowed;
  const clientMetricsResponse = { 204: Type.Null(), 429: Type.Null() };

  // How fast pages open for real visitors: a histogram per measure, no visitor
  // in it. A browser sends these as it leaves a page, so nobody reads the answer.
  app.post(
    '/api/client-vitals',
    { schema: { body: ClientVital, response: clientMetricsResponse } },
    async (request, reply) => {
      if (!clientMetricsAllowed(ctx.clientIp(request.raw))) {
        return reply.code(429).send(null);
      }
      recordWebVital(request.body.name, request.body.value);
      return reply.code(204).send(null);
    }
  );

  app.post(
    '/api/client-desktop-telemetry',
    { bodyLimit: 1024, schema: { body: ClientDesktopTelemetry, response: clientMetricsResponse } },
    async (request, reply) => {
      if (!clientMetricsAllowed(ctx.clientIp(request.raw))) return reply.code(429).send(null);
      recordDesktopTelemetry(request.body);
      return reply.code(204).send(null);
    }
  );

  // Browser log intake. The room client buffers what it saw locally and posts
  // the buffer when a call fails, which is the only way a microphone, screen
  // share or reconnect failure on someone else's machine becomes visible here.
  // Records are re-emitted into the same stream as server records rather than
  // stored, so they age out with the rest of the logs and need no schema.
  app.post(
    '/api/client-logs',
    { schema: { response: { 202: ClientLogsAccepted, 404: Failure, 429: Failure } } },
    async (request, reply) => {
      if (!deps.clientLogs.enabled) return reply.code(404).send(failure('Not found', { code: 'not_found' }));

      const clientIp = ctx.clientIp(request.raw);
      const rate = deps.clientLogs.limiter.check(`client-logs:${clientIp}`);
      if (!rate.allowed) {
        return reply
          .code(429)
          .header('Retry-After', String(rate.retryAfterSeconds))
          .send(failure('Слишком много попыток, попробуйте позже', { code: 'rate_limited' }));
      }

      const session = await ctx.resolveSession(request.raw);
      const batch = normalizeClientLogBatch(request.body ?? {});
      if (batch.dropped > 0) {
        request.log.warn(
          { evt: LOG_EVENTS.CLIENT_REPORT_REJECTED, dropped: batch.dropped, accepted: batch.events.length },
          'client log records were rejected'
        );
      }

      // The shared fields are bound once so each record carries the identity of
      // the reporter without the client being able to claim one.
      const reporter = {
        source: 'web',
        clientSessionId: batch.sessionId || undefined,
        userId: session?.user?.id || undefined,
        ipHash: ctx.hashIp(clientIp)
      };
      for (const event of batch.events) {
        const level = event.level;
        request.log[level](
          {
            evt: LOG_EVENTS.CLIENT_REPORT,
            ...reporter,
            ns: event.ns,
            at: event.at,
            stale: event.stale || undefined,
            ctx: event.ctx
          },
          event.msg
        );
      }

      return reply.code(202).send({
        ok: true as const,
        accepted: batch.events.length,
        dropped: batch.dropped,
        limits: { ...CLIENT_LOG_LIMITS }
      });
    }
  );
}
