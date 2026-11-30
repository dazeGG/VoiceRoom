import type pg from 'pg';
import { isDiagnosticsReport } from '@voiceroom/shared/contracts/diagnostics';
import {
  CHAT_FILE_MAX_BYTES,
  DIAGNOSTICS_FILE_NAME_PATTERN,
  DIAGNOSTICS_MAX_BYTES,
  DIAGNOSTICS_MIME_TYPE,
  type AttachmentDraft
} from '@voiceroom/shared/contracts/media';
import { epochMillis } from '../../platform/epoch-millis.ts';
import { codeOf } from '../../platform/error-code.ts';
import { kyselyOn, withTransaction } from '../../platform/db/kysely.ts';
import { DomainError } from '../../platform/http/domain-error.ts';
import type { Attachment, AttachmentRepository } from './attachment.repository.ts';
import type { MediaJobRepository } from './media-job.repository.ts';
import type { MediaPressureService } from './media-pressure.service.ts';
import type { MediaQuotaService } from './media-quota.service.ts';
import { chunkBuffer, type ByteChunks, type MediaStorage } from './storage.ts';
import {
  attachmentFileName,
  attachmentKind,
  chatFileMimeType,
  chatFileName,
  ownsAttachment
} from './attachment.policy.ts';
import {
  IMAGE_MIME,
  MAX_INPUT_PIXELS,
  MAX_UPLOAD_BYTES,
  detectExactContainer,
  imagePageCount,
  matchesImageContainer,
  openImage
} from './image-input.policy.ts';

type Client = Pick<pg.PoolClient, 'query'> | null | undefined;
type UploadStream = ByteChunks & { resume?: () => unknown };

export type PublicAttachment = Readonly<AttachmentDraft>;

const diagnosticsTooLarge = () => new DomainError('media_too_large', 413, 'The diagnostics file exceeds 512 KiB');
const chatFileTooLarge = () => new DomainError('media_too_large', 413, 'Chat file exceeds 25 MiB');
const imageTooLarge = () =>
  new DomainError('media_too_large', 413, `Image exceeds ${MAX_UPLOAD_BYTES / (1024 * 1024)} MiB`);
const invalidDiagnostics = (message: string) => new DomainError('media_diagnostics_invalid', 400, message);
const strictUtf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

function publicAttachment(attachment: Attachment | null | undefined): PublicAttachment | null {
  if (!attachment) return null;
  return Object.freeze({
    id: attachment.id,
    context: attachment.context,
    state: attachment.state,
    mimeType: attachment.mimeType,
    bytes: attachment.originalBytes,
    width: attachment.width,
    height: attachment.height,
    failureCode: attachment.failureCode,
    createdAt: epochMillis(attachment.createdAt),
    updatedAt: epochMillis(attachment.updatedAt),
    kind: attachmentKind(attachment),
    name: attachmentFileName(attachment)
  });
}

async function readBounded(stream: ByteChunks, maxBytes: number, tooLarge = imageTooLarge): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of stream) {
    const value = chunkBuffer(chunk);
    bytes += value.length;
    if (bytes > maxBytes) throw tooLarge();
    chunks.push(value);
  }
  return Buffer.concat(chunks, bytes);
}

function createMediaService({
  attachmentRepository: attachments,
  jobRepository,
  pressureService,
  quotaService: quotas,
  storage: files,
  maxUploadBytes = MAX_UPLOAD_BYTES,
  maxInputPixels = MAX_INPUT_PIXELS,
  filesEnabled = false,
  isRoomAttachmentAllowed = async () => false
}: {
  attachmentRepository: Pick<
    AttachmentRepository,
    | 'findById'
    | 'markUploaded'
    | 'markFailed'
    | 'markFileReady'
    | 'markDeleted'
    | 'retryProcessing'
    | 'withAttachmentLock'
    | 'clearPhysicalData'
  >;
  jobRepository: Pick<MediaJobRepository, 'enqueue'>;
  pressureService: Pick<MediaPressureService, 'assertAcceptingUploads'>;
  quotaService: MediaQuotaService;
  storage: Pick<MediaStorage, 'openRead' | 'save' | 'removeAttachment'>;
  maxUploadBytes?: number;
  maxInputPixels?: number;
  filesEnabled?: boolean;
  isRoomAttachmentAllowed?: (messageId: string) => Promise<boolean>;
}) {
  async function owned(id: string, ownerId: string, client?: Client): Promise<Attachment> {
    const attachment = await attachments.findById(id, { client });
    if (!ownsAttachment(attachment, ownerId) || attachment.deletedAt) {
      throw new DomainError('media_not_found', 404, 'Attachment not found');
    }
    if (
      attachment.context === 'room' &&
      attachment.roomMessageId &&
      !(await isRoomAttachmentAllowed(attachment.roomMessageId))
    ) {
      throw new DomainError('media_not_found', 404, 'Attachment not found');
    }
    return attachment;
  }

  async function createSlot({
    ownerId,
    context,
    clientRequestId,
    bytes,
    kind = 'image',
    name,
    mimeType
  }: {
    ownerId: string;
    context?: unknown;
    clientRequestId?: unknown;
    bytes?: unknown;
    kind?: unknown;
    name?: string | undefined;
    mimeType?: string | undefined;
  }): Promise<PublicAttachment | null> {
    await pressureService.assertAcceptingUploads();
    if (context !== 'room' && context !== 'dm')
      throw new DomainError('media_context_invalid', 400, 'Invalid attachment context');
    if (typeof clientRequestId !== 'string' || !clientRequestId.trim()) {
      throw new DomainError('media_request_id_required', 400, 'Client request id is required');
    }
    if (kind !== 'image' && kind !== 'diagnostics' && !(kind === 'file' && filesEnabled))
      throw new DomainError('media_type_unsupported', 415, 'This attachment type is unavailable');
    // The diagnostics file goes only into a direct message (to VoiceRoom).
    if (kind === 'diagnostics' && context !== 'dm')
      throw invalidDiagnostics('The diagnostics file belongs in a direct message');
    if (kind === 'diagnostics' && Number(bytes) > DIAGNOSTICS_MAX_BYTES) throw diagnosticsTooLarge();
    if (kind === 'file' && Number(bytes) > CHAT_FILE_MAX_BYTES) throw chatFileTooLarge();
    if (kind === 'image' && Number(bytes) > maxUploadBytes) throw imageTooLarge();
    const attachment = await quotas.reserve({
      ownerId,
      context,
      clientRequestId: clientRequestId.trim(),
      bytes,
      metadata:
        kind === 'image'
          ? {}
          : {
              kind,
              ...(kind === 'file' && name !== undefined && { originalName: chatFileName(name) }),
              ...(kind === 'file' && mimeType !== undefined && { claimedMimeType: chatFileMimeType(mimeType) })
            }
    });
    const reservedKind = attachment && attachmentKind(attachment);
    if (reservedKind && (kind === 'file' || reservedKind === 'file') && reservedKind !== kind) {
      throw new DomainError('media_state_conflict', 409, 'Attachment request was already used for a different kind');
    }
    return publicAttachment(attachment);
  }

  async function inspectOriginal(
    attachmentId: string,
    claimedMimeType: string | undefined
  ): Promise<{ height: number; mimeType: string; width: number }> {
    const opened = await files.openRead(attachmentId, 'original');
    const buffer = await readBounded(opened.stream, maxUploadBytes);
    const container = detectExactContainer(buffer);
    if (!container) throw new DomainError('media_invalid_image', 400, 'Invalid or unsafe image container');
    try {
      const image = openImage(buffer, maxInputPixels);
      const metadata = await image.metadata();
      if (!matchesImageContainer(container, metadata))
        throw new DomainError('media_type_unsupported', 415, 'Image does not match a supported raster format');
      const mimeType = IMAGE_MIME[container];
      if (claimedMimeType && claimedMimeType !== 'application/octet-stream' && claimedMimeType !== mimeType) {
        throw new DomainError('media_type_mismatch', 415, 'Image content does not match its MIME type');
      }
      const width = metadata.width;
      const height = metadata.pageHeight ?? metadata.height;
      if (width * height * imagePageCount(container, metadata) > maxInputPixels) {
        throw new DomainError('media_pixel_limit', 413, 'Image dimensions exceed the safe limit');
      }
      await image.clone().resize(1, 1, { fit: 'inside' }).toBuffer();
      return { height, mimeType, width };
    } catch (cause) {
      if (cause instanceof DomainError) throw cause;
      throw new DomainError('media_invalid_image', 400, 'Invalid or unsafe image', { cause });
    }
  }

  async function validateDiagnostics(id: string, mimeType: string | undefined, originalName: string | undefined) {
    const claimed = (mimeType ?? '').split(';')[0]?.trim().toLowerCase();
    if (claimed !== DIAGNOSTICS_MIME_TYPE) throw invalidDiagnostics('The diagnostics file must be plain text');
    const name = originalName?.split(/[\\/]/).at(-1)?.trim() ?? '';
    if (!DIAGNOSTICS_FILE_NAME_PATTERN.test(name)) throw invalidDiagnostics('Unexpected diagnostics file name');
    const opened = await files.openRead(id, 'original');
    const content = await readBounded(opened.stream, DIAGNOSTICS_MAX_BYTES, diagnosticsTooLarge);
    let report: string;
    try {
      report = strictUtf8.decode(content);
    } catch (cause) {
      throw new DomainError('media_diagnostics_invalid', 400, 'The diagnostics file is not UTF-8 text', { cause });
    }
    if (!isDiagnosticsReport(report))
      throw invalidDiagnostics('The file does not match the VoiceRoom diagnostics format');
    return name;
  }

  // Both file kinds become ready in one transaction. Only diagnostics need content validation.
  async function acceptFile(
    attachment: Attachment,
    body: UploadStream,
    mimeType: string | undefined,
    originalName: string | undefined,
    client: pg.PoolClient
  ): Promise<PublicAttachment | null> {
    const { id } = attachment;
    const diagnostics = attachmentKind(attachment) === 'diagnostics';
    const maxBytes = diagnostics ? DIAGNOSTICS_MAX_BYTES : CHAT_FILE_MAX_BYTES;
    try {
      const saved = await files.save(id, 'original', body, { maxBytes });
      if (saved.bytes === 0) {
        throw diagnostics
          ? invalidDiagnostics('The diagnostics file is empty')
          : new DomainError('media_size_invalid', 413, 'The chat file is empty');
      }
      if (attachment.reservedBytes && saved.bytes > attachment.reservedBytes) {
        throw new DomainError('media_size_mismatch', 413, 'The file exceeds its reserved size');
      }
      const name = diagnostics
        ? await validateDiagnostics(id, mimeType, originalName)
        : (attachmentFileName(attachment) ?? chatFileName(originalName));
      const claimed = attachment.metadata.claimedMimeType;
      const type = diagnostics
        ? DIAGNOSTICS_MIME_TYPE
        : chatFileMimeType(typeof claimed === 'string' ? claimed : mimeType);

      // The advisory lock holds a dedicated connection outside a transaction.
      const ready = await withTransaction(kyselyOn(client), async (tx) => {
        const accepted = await attachments.markFileReady(
          id,
          { bytes: saved.bytes, originalStorageKey: saved.key, originalName: name, mimeType: type },
          tx
        );
        if (!accepted) throw new DomainError('media_state_conflict', 409, 'Attachment upload was superseded');
        return accepted;
      });
      return publicAttachment(ready);
    } catch (error) {
      const code = codeOf(error);
      await files.removeAttachment(id).catch(() => {});
      await attachments
        .markFailed(
          id,
          code === 'MEDIA_TOO_LARGE'
            ? 'media_too_large'
            : code || (diagnostics ? 'media_diagnostics_invalid' : 'media_error'),
          client
        )
        .catch(() => {});
      if (code === 'MEDIA_TOO_LARGE') throw diagnostics ? diagnosticsTooLarge() : chatFileTooLarge();
      throw error;
    }
  }

  async function upload({
    id,
    ownerId,
    stream,
    mimeType,
    originalName
  }: {
    id: string;
    ownerId: string;
    stream?: UploadStream | null | undefined;
    mimeType?: string;
    originalName?: string | undefined;
  }): Promise<PublicAttachment | null> {
    await pressureService.assertAcceptingUploads();
    if (!stream) throw new DomainError('media_body_required', 400, 'Attachment body is required');
    const body = stream;
    return attachments.withAttachmentLock(id, async (client) => {
      const attachment = await owned(id, ownerId, client);
      const kind = attachmentKind(attachment);
      if (attachment.internalState === 'processing' || attachment.state === 'ready') {
        body.resume?.();
        return publicAttachment(attachment);
      }
      if (attachment.internalState !== 'uploading') {
        body.resume?.();
        throw new DomainError('media_state_conflict', 409, 'Attachment cannot be uploaded in its current state');
      }
      if (kind === 'file' && !filesEnabled) {
        body.resume?.();
        throw new DomainError('media_type_unsupported', 415, 'Chat files are unavailable');
      }
      if (kind !== 'image') return acceptFile(attachment, body, mimeType, originalName, client);
      try {
        const saved = await files.save(id, 'original', body, { maxBytes: maxUploadBytes });
        if (attachment.reservedBytes && saved.bytes > attachment.reservedBytes) {
          throw new DomainError('media_size_mismatch', 413, 'Image exceeds its reserved size');
        }
        const image = await inspectOriginal(id, mimeType);
        const name =
          attachment.context === 'dm'
            ? originalName?.split(/[\\/]/).at(-1)?.replaceAll('\0', '').trim().slice(0, 255)
            : undefined;
        const updated = await attachments.markUploaded(
          id,
          {
            mimeType: image.mimeType,
            bytes: saved.bytes,
            width: image.width,
            height: image.height,
            originalStorageKey: saved.key,
            originalName: name
          },
          client
        );
        if (!updated) throw new DomainError('media_state_conflict', 409, 'Attachment upload was superseded');
        await jobRepository.enqueue(id, { client });
        return publicAttachment(updated);
      } catch (error) {
        const code = codeOf(error);
        await files.removeAttachment(id).catch(() => {});
        if (code === 'MEDIA_TOO_LARGE') {
          await attachments.markFailed(id, 'media_too_large', client).catch(() => {});
          throw imageTooLarge();
        }
        await attachments.markFailed(id, code || 'media_invalid_image', client).catch(() => {});
        throw error;
      }
    });
  }

  async function status({ id, ownerId }: { id: string; ownerId: string }): Promise<PublicAttachment | null> {
    return publicAttachment(await owned(id, ownerId));
  }

  async function remove({ id, ownerId }: { id: string; ownerId: string }): Promise<PublicAttachment | null> {
    await owned(id, ownerId);
    const deleted = await attachments.markDeleted(id);
    await files.removeAttachment(id).catch(() => {});
    await attachments.clearPhysicalData(id).catch(() => {});
    return publicAttachment(deleted);
  }

  async function retry({ id, ownerId }: { id: string; ownerId: string }): Promise<PublicAttachment | null> {
    await pressureService.assertAcceptingUploads();
    const attachment = await owned(id, ownerId);
    if (
      attachmentKind(attachment) !== 'image' ||
      attachment.internalState !== 'failed' ||
      !attachment.storageKeys.original
    ) {
      throw new DomainError('media_retry_unavailable', 409, 'Attachment cannot be retried');
    }
    const updated = await attachments.retryProcessing(id);
    await jobRepository.enqueue(id);
    return publicAttachment(updated);
  }

  return Object.freeze({ createSlot, remove, retry, status, upload });
}

export type MediaService = ReturnType<typeof createMediaService>;

export { MAX_INPUT_PIXELS, MAX_UPLOAD_BYTES, createMediaService, detectExactContainer };
