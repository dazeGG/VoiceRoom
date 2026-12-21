import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { Type } from 'typebox';
import { Value } from 'typebox/value';
import { Failure } from '@voiceroom/shared/contracts/http';
import {
  VoiceDiagnosticsPreview,
  VoiceDiagnosticsQuery,
  VoiceDiagnosticsReport
} from '@voiceroom/shared/contracts/voice-diagnostics';
import type { ApiContext } from '../../app/context.ts';
import type { RateCheck } from '../../lib/rate-limit.ts';
import { sendRateLimited } from '../../platform/http/http-kit.ts';
import type { createVoiceDiagnosticsService } from './voice-diagnostics.service.ts';

type Deps = {
  diagnostics: ReturnType<typeof createVoiceDiagnosticsService>;
  limiter: RateCheck;
  staffUserId(request: FastifyRequest, reply: FastifyReply): Promise<string | null>;
};

export function registerVoiceDiagnosticsRoutes(root: FastifyInstance, _ctx: ApiContext, deps: Deps): void {
  const app = root.withTypeProvider<TypeBoxTypeProvider>();
  app.get(
    '/api/admin/voice-diagnostics',
    {
      exposeHeadRoute: false,
      onRequest: async (_request, reply) => {
        reply.header('Cache-Control', 'no-store').header('Referrer-Policy', 'no-referrer');
      },
      // Both references, duplicates and extra filters must fail before coercion or stripping.
      validatorCompiler: () => (data: unknown) =>
        Value.Check(VoiceDiagnosticsQuery, data)
          ? { value: data }
          : { error: new Error('Invalid voice diagnostics query') },
      schema: {
        querystring: VoiceDiagnosticsQuery,
        response: { 200: Type.Union([VoiceDiagnosticsReport, VoiceDiagnosticsPreview]), '4xx': Failure, '5xx': Failure }
      }
    },
    async (request, reply) => {
      const actor = await deps.staffUserId(request, reply);
      if (!actor) return reply;
      const decision = deps.limiter.check(actor);
      if (!decision.allowed) {
        return sendRateLimited(reply, {
          code: 'rate_limited',
          message: 'Too many diagnostics requests',
          retryAfterSeconds: decision.retryAfterSeconds
        });
      }
      return deps.diagnostics(actor, request.query);
    }
  );
}
