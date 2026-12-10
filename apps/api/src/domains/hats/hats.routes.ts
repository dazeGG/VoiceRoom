import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import type { FastifyInstance } from 'fastify';
import { ClaimGuestHatBody, MyHatsResponse, SetHeartHatBody, SetWornHatBody } from '@voiceroom/shared/contracts/hats';
import { Failure } from '@voiceroom/shared/contracts/http';
import { RedeemPromoBody, RedeemPromoResponse } from '@voiceroom/shared/contracts/promo';
import { requireSession, type ApiContext } from '../../app/context.ts';
import { createRateLimiter } from '../../lib/rate-limit.ts';
import { sendRateLimited } from '../../platform/http/http-kit.ts';
import type { HatsService } from './hats.service.ts';

export function registerHatsRoutes(root: FastifyInstance, ctx: ApiContext, hats: HatsService) {
  const app = root.withTypeProvider<TypeBoxTypeProvider>();
  const response = { 200: MyHatsResponse, '4xx': Failure };
  const promoPerUser = createRateLimiter({ limit: 5, windowMs: 60_000 });
  const promoPerIp = createRateLimiter({ limit: 20, windowMs: 60_000 });

  app.get('/api/hats', { schema: { response } }, async (request) => {
    const { user } = await requireSession(ctx, request);
    return { ok: true as const, hats: await hats.get(user.id) };
  });

  app.put('/api/hats/worn', { schema: { body: SetWornHatBody, response } }, async (request) => {
    const { user } = await requireSession(ctx, request);
    return { ok: true as const, hats: await hats.setWorn(user.id, request.body.hat) };
  });

  app.put('/api/hats/heart', { schema: { body: SetHeartHatBody, response } }, async (request) => {
    const { user } = await requireSession(ctx, request);
    return { ok: true as const, hats: await hats.setHeart(user.id, request.body.hat) };
  });

  app.post('/api/hats/promo-hidden', { schema: { response } }, async (request) => {
    const { user } = await requireSession(ctx, request);
    return { ok: true as const, hats: await hats.hidePromo(user.id) };
  });

  app.post('/api/hats/claim', { schema: { body: ClaimGuestHatBody, response } }, async (request) => {
    const { user } = await requireSession(ctx, request);
    return { ok: true as const, hats: await hats.claim(user.id, request.body.hat) };
  });

  app.post(
    '/api/promo/redeem',
    {
      bodyLimit: 1024,
      schema: { body: RedeemPromoBody, response: { 200: RedeemPromoResponse, '4xx': Failure } }
    },
    async (request, reply) => {
      const { user } = await requireSession(ctx, request);
      const byUser = promoPerUser.check(user.id);
      const byIp = promoPerIp.check(ctx.clientIp(request.raw));
      if (!byUser.allowed || !byIp.allowed) {
        return sendRateLimited(reply, {
          code: 'rate_limited',
          message: 'Слишком много попыток, попробуйте позже',
          retryAfterSeconds: Math.max(
            byUser.allowed ? 0 : byUser.retryAfterSeconds,
            byIp.allowed ? 0 : byIp.retryAfterSeconds
          )
        });
      }
      return {
        ok: true as const,
        reward: 'all_hats' as const,
        hats: await hats.redeemPromo(user.id, request.body.code)
      };
    }
  );
}
