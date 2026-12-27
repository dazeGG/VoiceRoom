import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import type { FastifyInstance } from 'fastify';
import { Failure } from '@voiceroom/shared/contracts/http';
import { RBetaInvitation } from '@voiceroom/shared/contracts/r-beta';
import type { ApiContext } from '../../app/context.ts';
import type { RInvitationService } from './r-invitation.service.ts';

export function registerRInvitationRoutes(
  root: FastifyInstance,
  ctx: Pick<ApiContext, 'resolveSession'>,
  deps: { invitation: RInvitationService }
): void {
  const app = root.withTypeProvider<TypeBoxTypeProvider>();

  // Without a session the caller is a guest.
  app.get('/api/r-beta', { schema: { response: { 200: RBetaInvitation, '5xx': Failure } } }, async (request) => {
    const user = (await ctx.resolveSession(request.raw))?.user;
    return deps.invitation(user ? { id: user.id, login: user.login } : null);
  });
}
