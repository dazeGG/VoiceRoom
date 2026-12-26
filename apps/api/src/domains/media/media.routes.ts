/// <reference types="@fastify/multipart" />
// Chat attachments over HTTP: reserve a slot, upload its bytes (multipart or
// a raw body), poll its processing, retry or delete it, and read a variant of
// a visible attachment. Every refusal carries the media service's code.

import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { Failure, IdParams } from '@voiceroom/shared/contracts/http';
import {
  AttachmentAnswer,
  AttachmentVariantParams,
  AttachmentVariantQuery,
  CHAT_FILE_MAX_BYTES,
  CreateAttachmentBody
} from '@voiceroom/shared/contracts/media';
import { isUuid } from '@voiceroom/shared/validation';
import type { ApiContext } from '../../app/context.ts';
import { failure, optionalJsonBody } from '../../platform/http/http-kit.ts';
import type { MediaService, PublicAttachment } from './media.service.ts';
import { openedMediaHeaders, type OpenedMedia } from './media-visibility.service.ts';

export interface MediaRoutesDeps {
  media: MediaService;
  /** Opens a variant the viewer may see; without it the variant route is not served. */
  visibility?: {
    open(input: {
      attachmentId: string;
      variant: unknown;
      viewerId: string;
      range?: string | undefined;
    }): Promise<OpenedMedia>;
  } | null;
}

function cleanAttachmentId(value: unknown): string {
  const id = typeof value === 'string' ? value.trim() : '';
  return isUuid(id) ? id : '';
}

const answers = { 200: AttachmentAnswer, '4xx': Failure, '5xx': Failure };

async function noStore(_request: FastifyRequest, reply: FastifyReply): Promise<void> {
  reply.header('Cache-Control', 'no-store');
}

export function registerMediaRoutes(root: FastifyInstance, ctx: ApiContext, deps: MediaRoutesDeps): void {
  const app = root.withTypeProvider<TypeBoxTypeProvider>();
  // A failure the services do not classify answers with the domain's own code.
  const config = { errorFallback: 'media_error' as const };
  const { media } = deps;

  async function signedIn(request: FastifyRequest, reply: FastifyReply): Promise<string | null> {
    const userId = (await ctx.resolveSession(request.raw))?.user?.id;
    if (userId) return userId;
    reply.code(401).send(failure('Authentication required', { code: 'authentication_required' }));
    return null;
  }

  function attachmentId(raw: string, reply: FastifyReply): string {
    const id = cleanAttachmentId(raw);
    if (!id) reply.code(400).send(failure('Invalid attachment id', { code: 'media_attachment_id_invalid' }));
    return id;
  }

  /** Runs one owner operation on an attachment and answers it. */
  async function answer(
    reply: FastifyReply,
    operation: () => Promise<PublicAttachment | null>,
    status: 200 | 201 = 200
  ) {
    const attachment = await operation();
    if (!attachment) return reply.code(404).send(failure('Attachment not found', { code: 'media_not_found' }));
    return reply.code(status).send({ ok: true as const, attachment });
  }

  app.post(
    '/api/media/attachments',
    {
      config,
      onRequest: noStore,
      preValidation: optionalJsonBody,
      schema: { body: CreateAttachmentBody, response: { ...answers, 201: AttachmentAnswer } }
    },
    async (request, reply) => {
      const ownerId = await signedIn(request, reply);
      if (!ownerId) return reply;
      const { context, clientRequestId, bytes, kind, name, mimeType, voice } = request.body;
      return answer(
        reply,
        () =>
          media.createSlot({
            ownerId,
            context,
            clientRequestId,
            bytes,
            ...(kind !== undefined && { kind }),
            ...(name !== undefined && { name }),
            ...(mimeType !== undefined && { mimeType }),
            ...(voice !== undefined && { voice })
          }),
        201
      );
    }
  );

  app.put(
    '/api/media/attachments/:id/content',
    { config, onRequest: noStore, schema: { params: IdParams, response: answers } },
    async (request, reply) => {
      const ownerId = await signedIn(request, reply);
      if (!ownerId) return reply;
      const id = attachmentId(request.params.id, reply);
      if (!id) return reply;
      return answer(reply, async () => {
        let stream: AsyncIterable<unknown> | undefined = request.raw;
        let mimeType = String(request.headers['content-type'] || '').split(';')[0] ?? '';
        let originalName: string | undefined;
        if (mimeType.startsWith('multipart/')) {
          // Let bounded storage see one extra byte so it can reject an oversized upload.
          const part = await request.file({ limits: { fileSize: CHAT_FILE_MAX_BYTES + 1 } });
          stream = part?.file;
          mimeType = part?.mimetype || '';
          originalName = part?.filename;
        }
        return media.upload({ id, ownerId, stream, mimeType, originalName });
      });
    }
  );

  app.get(
    '/api/media/attachments/:id',
    { config, onRequest: noStore, schema: { params: IdParams, response: answers } },
    async (request, reply) => {
      const ownerId = await signedIn(request, reply);
      if (!ownerId) return reply;
      const id = attachmentId(request.params.id, reply);
      if (!id) return reply;
      return answer(reply, () => media.status({ id, ownerId }));
    }
  );

  app.post(
    '/api/media/attachments/:id/retry',
    { config, schema: { params: IdParams, response: answers } },
    async (request, reply) => {
      const ownerId = await signedIn(request, reply);
      if (!ownerId) return reply;
      const id = attachmentId(request.params.id, reply);
      if (!id) return reply;
      return answer(reply, () => media.retry({ id, ownerId }));
    }
  );

  app.delete(
    '/api/media/attachments/:id',
    { config, schema: { params: IdParams, response: answers } },
    async (request, reply) => {
      const ownerId = await signedIn(request, reply);
      if (!ownerId) return reply;
      const id = attachmentId(request.params.id, reply);
      if (!id) return reply;
      return answer(reply, () => media.remove({ id, ownerId }));
    }
  );

  const { visibility } = deps;
  if (!visibility) return;
  // The image or file itself is binary, so the route has no response schema.
  // The `file` variant is sent as a download, except a voice message, which
  // plays inline and serves single byte ranges (Safari asks for them).
  app.get(
    '/api/media/attachments/:id/:variant',
    {
      config,
      schema: {
        params: AttachmentVariantParams,
        querystring: AttachmentVariantQuery
      }
    },
    async (request, reply) => {
      const viewerId = await signedIn(request, reply);
      if (!viewerId) return reply;
      const id = attachmentId(request.params.id, reply);
      if (!id) return reply;
      const etag = `"${id}-${request.params.variant}"`;
      // A range of another representation is no use: If-Range then asks for all of it.
      const ifRange = request.headers['if-range'];
      const opened = await visibility.open({
        attachmentId: id,
        variant: request.params.variant,
        viewerId,
        range: ifRange === undefined || ifRange === etag ? request.headers.range : undefined
      });
      // A variant never changes once made. The browser keeps it but asks each
      // time, so a viewer who lost access or a deleted image still gets the 404
      // above, and an unchanged image costs a round trip instead of a download.
      reply.header('Cache-Control', 'private, no-cache').header('ETag', etag);
      if (request.headers['if-none-match'] === etag) {
        opened.stream.destroy();
        return reply.code(304).send();
      }
      if (opened.extension === 'audio' && opened.range) reply.code(opened.range === 'unsatisfiable' ? 416 : 206);
      reply.headers(openedMediaHeaders(opened, request.query.download === '1'));
      if (opened.extension === 'audio' && opened.range === 'unsatisfiable') {
        opened.stream.destroy();
        return reply.send();
      }
      return reply.send(opened.stream);
    }
  );
}
