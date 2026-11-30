import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { Failure } from '@voiceroom/shared/contracts/http';
import { RoomPeerAvatarImage, RoomPeerAvatarParams, RoomPeerAvatarQuery } from '@voiceroom/shared/contracts/rooms';
import type { FastifyInstance } from 'fastify';
import type { ApiContext } from '../../app/context.ts';
import { failure } from '../../platform/http/http-kit.ts';
import type { PresencePeer } from './room-views.ts';

export function registerGuestAvatarRoutes(
  root: FastifyInstance,
  _ctx: ApiContext,
  deps: { findPeer(roomId: string, peerId: string): PresencePeer | undefined }
): void {
  const app = root.withTypeProvider<TypeBoxTypeProvider>();
  app.get(
    '/api/rooms/:roomId/peers/:peerId/avatar',
    {
      schema: {
        params: RoomPeerAvatarParams,
        querystring: RoomPeerAvatarQuery,
        response: { 200: RoomPeerAvatarImage, 404: Failure }
      }
    },
    (request, reply) => {
      const { roomId, peerId } = request.params;
      const { v } = request.query;
      const peer = deps.findPeer(roomId, peerId);
      const avatar = peer?.guestAvatar;
      if (!avatar || peer.accountUserId || (v !== undefined && v !== avatar.version)) {
        reply
          .header('Cache-Control', 'no-store')
          .code(404)
          .send(failure('Avatar not found', { code: 'image_not_found' }));
        return;
      }
      reply
        .header('Cache-Control', 'private, max-age=31536000, immutable')
        .header('X-Content-Type-Options', 'nosniff')
        .type(avatar.contentType)
        .code(200)
        .send(avatar.bytes);
    }
  );
}
