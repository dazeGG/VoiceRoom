import type { Readable } from 'node:stream';
import { DomainError } from '../../platform/http/domain-error.ts';
import type { Attachment, AttachmentRepository } from './attachment.repository.ts';
import type { MediaStorage } from './storage.ts';
import {
  attachmentFileName,
  attachmentKind,
  attachmentVoice,
  DOWNLOAD_MIME_TYPE,
  ownsAttachment,
  parseByteRange,
  voiceFileName,
  voiceMimeType,
  type ByteRange
} from './attachment.policy.ts';

type AttachmentCheck = (input: { attachment: Attachment; viewerId: string }) => unknown;

/** An image variant, a playable voice message or a stored download. */
export type OpenedMedia =
  | Readonly<{
      /** The whole recording's size; the stream holds only `range` of it. */
      bytes: number;
      extension: 'audio';
      mimeType: string;
      fileName: string;
      range: ByteRange | 'unsatisfiable' | null;
      stream: Readable;
    }>
  | Readonly<{ bytes: number; extension: 'webp'; mimeType: 'image/webp'; stream: Readable }>
  | Readonly<{
      bytes: number;
      extension: 'txt';
      mimeType: 'text/plain; charset=utf-8';
      fileName: string;
      stream: Readable;
    }>
  | Readonly<{
      bytes: number;
      extension: null;
      mimeType: typeof DOWNLOAD_MIME_TYPE;
      fileName: string;
      stream: Readable;
    }>;

function fileDisposition(name: string): string {
  const fallback = name.replace(/[^\x20-\x7e]|["\\/%]/gu, '_');
  const encoded = encodeURIComponent(name.toWellFormed()).replace(
    /[!'()*]/g,
    (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`
  );
  return `attachment; filename="${fallback}"; filename*=UTF-8''${encoded}`;
}

/** Images and voice messages can show inline. Other files always download. */
export function openedMediaHeaders(opened: OpenedMedia, download: boolean): Record<string, string> {
  if (opened.extension === 'audio') {
    const { bytes, range } = opened;
    const slice = range && range !== 'unsatisfiable' ? range : null;
    return {
      'Accept-Ranges': 'bytes',
      'Content-Disposition': `${download ? 'attachment' : 'inline'}; filename="${opened.fileName}"`,
      'Content-Length': String(range === 'unsatisfiable' ? 0 : slice ? slice.end - slice.start + 1 : bytes),
      ...(slice && { 'Content-Range': `bytes ${slice.start}-${slice.end}/${bytes}` }),
      ...(range === 'unsatisfiable' && { 'Content-Range': `bytes */${bytes}` }),
      'Content-Type': opened.mimeType,
      'Content-Security-Policy': "sandbox; default-src 'none'",
      'X-Content-Type-Options': 'nosniff'
    };
  }
  if (opened.extension !== 'webp') {
    return {
      'Content-Disposition':
        opened.extension === 'txt' ? `attachment; filename="${opened.fileName}"` : fileDisposition(opened.fileName),
      'Content-Length': String(opened.bytes),
      'Content-Type': opened.mimeType,
      'X-Content-Type-Options': 'nosniff',
      ...(opened.extension === null && { 'Content-Security-Policy': "sandbox; default-src 'none'" })
    };
  }
  return {
    'Content-Disposition': `${download ? 'attachment' : 'inline'}; filename="image.${opened.extension}"`,
    'Content-Length': String(opened.bytes),
    'Content-Type': opened.mimeType
  };
}

// Every refusal looks the same, so a viewer cannot tell a hidden attachment from a missing one.
function notFound(): DomainError {
  return new DomainError('media_not_found', 404, 'Attachment not found');
}

// A context wired without its check shows nothing.
const denyAll: AttachmentCheck = async () => false;

function createMediaVisibilityService({
  attachmentRepository: attachments,
  authorizeDirectAttachment = denyAll,
  authorizeRoomAttachment = denyAll,
  storage: files,
  onAuthorizationInvariantFailure = () => {}
}: {
  attachmentRepository: Pick<AttachmentRepository, 'findById'>;
  authorizeDirectAttachment?: AttachmentCheck;
  authorizeRoomAttachment?: AttachmentCheck;
  storage: Pick<MediaStorage, 'openRead'>;
  onAuthorizationInvariantFailure?: () => void;
}) {
  async function requireVisible(attachment: Attachment | null, viewerId: string): Promise<void> {
    if (!attachment || attachment.internalState !== 'ready' || attachment.deletedAt) throw notFound();
    if (!attachment.boundAt) {
      if (!ownsAttachment(attachment, viewerId)) throw notFound();
      return;
    }
    if (attachment.context === 'room') {
      if ((await authorizeRoomAttachment({ attachment, viewerId })) !== true) throw notFound();
      return;
    }
    if (attachment.context === 'dm') {
      if ((await authorizeDirectAttachment({ attachment, viewerId })) !== true) throw notFound();
      return;
    }
    onAuthorizationInvariantFailure();
    throw notFound();
  }

  async function open({
    attachmentId,
    variant,
    viewerId,
    range
  }: {
    attachmentId: string;
    variant: unknown;
    viewerId: string;
    /** The request's Range header; only a voice message answers it. */
    range?: string | undefined;
  }): Promise<OpenedMedia> {
    if (variant !== 'preview' && variant !== 'processed' && variant !== 'file') throw notFound();
    const visible = await attachments.findById(attachmentId);
    if (!visible) throw notFound();
    await requireVisible(visible, viewerId);
    // A file has only itself; an image has only its variants.
    const kind = attachmentKind(visible);
    const isFile = kind !== 'image';
    const fileName = attachmentFileName(visible);
    if (isFile !== (variant === 'file') || (isFile && !fileName)) throw notFound();
    const read = (slice?: ByteRange) =>
      files.openRead(visible.id, isFile ? 'original' : variant, slice).catch(() => {
        onAuthorizationInvariantFailure();
        throw notFound();
      });
    let opened = await read();
    const voiceType = kind === 'file' && attachmentVoice(visible) ? voiceMimeType(visible.mimeType) : null;
    if (voiceType) {
      const slice = parseByteRange(range, opened.bytes);
      if (slice && slice !== 'unsatisfiable') {
        opened.stream.destroy();
        opened = await read(slice);
      }
      return Object.freeze({
        bytes: opened.bytes,
        extension: 'audio',
        mimeType: voiceType,
        fileName: voiceFileName(voiceType),
        range: slice,
        stream: opened.stream
      });
    }
    if (kind === 'file' && fileName) {
      return Object.freeze({
        bytes: opened.bytes,
        extension: null,
        mimeType: DOWNLOAD_MIME_TYPE,
        fileName,
        stream: opened.stream
      });
    }
    if (kind === 'diagnostics' && fileName) {
      return Object.freeze({
        bytes: opened.bytes,
        extension: 'txt',
        mimeType: 'text/plain; charset=utf-8',
        fileName,
        stream: opened.stream
      });
    }
    return Object.freeze({
      bytes: opened.bytes,
      extension: 'webp',
      mimeType: 'image/webp',
      stream: opened.stream
    });
  }

  return Object.freeze({ open, requireVisible });
}

export { createMediaVisibilityService };
