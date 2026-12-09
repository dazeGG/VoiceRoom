import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import type { FastifyInstance } from 'fastify';
import { ClaimGuestHatBody, MyHatsResponse, SetHeartHatBody, SetWornHatBody } from '@voiceroom/shared/contracts/hats';
import { Failure } from '@voiceroom/shared/contracts/http';
import { requireSession, type ApiContext } from '../../app/context.ts';
import type { HatsService } from './hats.service.ts';

export function registerHatsRoutes(root: FastifyInstance, ctx: ApiContext, hats: HatsService) {
  const app = root.withTypeProvider<TypeBoxTypeProvider>();
  const response = { 200: MyHatsResponse, '4xx': Failure };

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
}
