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
import { chunkBuffer, type ByteChunks, type MediaStorage, type ReceivedMedia } from './storage.ts';
import {
  attachmentFileName,
  attachmentKind,
  attachmentVoice,
  matchesVoiceContainer,
  parseVoiceNote,
  voiceFileName,
  voiceMimeType,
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
type UploadStream = ByteChunks & { resume?: () => unknown; destroy?: (error?: Error) => unknown };

// Bodies are received without a database connection, so these bound them instead.
// Per account: twice the pending slots, to let every one be retried. In all: the
// largest bodies together stay under the disk space that uploads must leave free.
const MAX_RECEIVING_PER_OWNER = 16;
const MAX_RECEIVING = 64;
// Past half of the total each account is left with two, so that a few cannot take every place.
const BUSY_RECEIVING = 32;
const MAX_RECEIVING_PER_OWNER_WHEN_BUSY = 2;
const UPLOAD_TIMEOUT_MS = 30 * 60 * 1000;

export type PublicAttachment = Readonly<AttachmentDraft>;

const diagnosticsTooLarge = () => new DomainError('media_too_large', 413, 'The diagnostics file exceeds 512 KiB');
const chatFileTooLarge = () => new DomainError('media_too_large', 413, 'Chat file exceeds 25 MiB');
const imageTooLarge = () =>
  new DomainError('media_too_large', 413, `Image exceeds ${MAX_UPLOAD_BYTES / (1024 * 1024)} MiB`);
const invalidVoice = () => new DomainError('media_error', 400, 'Invalid voice message description');
const invalidDiagnostics = (message: string) => new DomainError('media_diagnostics_invalid', 400, message);
const strictUtf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

function publicAttachment(attachment: Attachment | null | undefined): PublicAttachment | null {
  if (!attachment) return null;
  const voice = attachmentVoice(attachment);
  return Object.freeze({
    ...(voice && { voice }),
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
  uploadTimeoutMs = UPLOAD_TIMEOUT_MS,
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
  storage: Pick<MediaStorage, 'openRead' | 'receive' | 'removeAttachment'>;
  maxUploadBytes?: number;
  maxInputPixels?: number;
  uploadTimeoutMs?: number;
  isRoomAttachmentAllowed?: (messageId: string) => Promise<boolean>;
}) {
  const receiving = new Map<string, number>();
  let receivingTotal = 0;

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
    mimeType,
    voice
  }: {
    ownerId: string;
    context?: unknown;
    clientRequestId?: unknown;
    bytes?: unknown;
    kind?: unknown;
    name?: string | undefined;
    mimeType?: string | undefined;
    voice?: unknown;
  }): Promise<PublicAttachment | null> {
    await pressureService.assertAcceptingUploads();
    if (context !== 'room' && context !== 'dm')
      throw new DomainError('media_context_invalid', 400, 'Invalid attachment context');
    if (typeof clientRequestId !== 'string' || !clientRequestId.trim()) {
      throw new DomainError('media_request_id_required', 400, 'Client request id is required');
    }
    if (kind !== 'image' && kind !== 'diagnostics' && kind !== 'file')
      throw new DomainError('media_type_unsupported', 415, 'This attachment type is unavailable');
    // The diagnostics file goes only into a direct message (to VoiceRoom).
    if (kind === 'diagnostics' && context !== 'dm')
      throw invalidDiagnostics('The diagnostics file belongs in a direct message');
    if (kind === 'diagnostics' && Number(bytes) > DIAGNOSTICS_MAX_BYTES) throw diagnosticsTooLarge();
    if (kind === 'file' && Number(bytes) > CHAT_FILE_MAX_BYTES) throw chatFileTooLarge();
    if (kind === 'image' && Number(bytes) > maxUploadBytes) throw imageTooLarge();
    const voiceMetadata = voice === undefined ? null : voiceSlot({ context, kind, name, mimeType, voice });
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
              ...(kind === 'file' && mimeType !== undefined && { claimedMimeType: chatFileMimeType(mimeType) }),
              ...voiceMetadata
            }
    });
    const reservedKind = attachment && attachmentKind(attachment);
    if (reservedKind && (kind === 'file' || reservedKind === 'file') && reservedKind !== kind) {
      throw new DomainError('media_state_conflict', 409, 'Attachment request was already used for a different kind');
    }
    return publicAttachment(attachment);
  }

  // What a voice message adds to its slot, or why it cannot be one.
  function voiceSlot(input: {
    context: 'room' | 'dm';
    kind: unknown;
    name: string | undefined;
    mimeType: string | undefined;
    voice: unknown;
  }) {
    if (input.context !== 'dm')
      throw new DomainError('media_context_invalid', 400, 'A voice message belongs in a direct message');
    const voice = input.kind === 'file' ? parseVoiceNote(input.voice) : null;
    if (!voice) throw invalidVoice();
    const type = voiceMimeType(input.mimeType);
    if (!type) throw new DomainError('media_type_unsupported', 415, 'This audio type is unavailable');
    // A claim with codecs is no storable MIME type, so the bare type replaces it.
    return { voice, claimedMimeType: type, ...(input.name === undefined && { originalName: voiceFileName(type) }) };
  }

  async function assertVoiceContainer(id: string, claimed: unknown): Promise<void> {
    const type = typeof claimed === 'string' ? voiceMimeType(claimed) : null;
    const opened = await files.openRead(id, 'original', { start: 0, end: 63 });
    const head = await readBounded(opened.stream, 64);
    if (!type || !matchesVoiceContainer(type, head))
      throw new DomainError('media_type_mismatch', 415, 'Audio content does not match its MIME type');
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

  /** Whether the bytes are already accepted; a slot that can take none is refused. */
  function isAccepted(attachment: Attachment): boolean {
    if (attachment.internalState === 'processing' || attachment.state === 'ready') return true;
    if (attachment.internalState === 'uploading') return false;
    throw new DomainError('media_state_conflict', 409, 'Attachment cannot be uploaded in its current state');
  }

  async function receiveBody(attachment: Attachment, ownerId: string, body: UploadStream): Promise<ReceivedMedia> {
    const active = receiving.get(ownerId) ?? 0;
    const allowed = receivingTotal >= BUSY_RECEIVING ? MAX_RECEIVING_PER_OWNER_WHEN_BUSY : MAX_RECEIVING_PER_OWNER;
    if (active >= allowed || receivingTotal >= MAX_RECEIVING) {
      body.resume?.();
      throw new DomainError('upload_rate_limited', 429, 'Too many uploads at once');
    }
    receiving.set(ownerId, active + 1);
    receivingTotal += 1;
    const timer = setTimeout(
      () => body.destroy?.(new DomainError('media_error', 408, 'The upload took too long')),
      uploadTimeoutMs
    );
    const limit = sizeLimit(attachment);
    const reserved = attachment.reservedBytes || limit;
    try {
      return await files.receive(attachment.id, 'original', body, { maxBytes: Math.min(limit, reserved) });
    } catch (error) {
      const failure =
        codeOf(error) !== 'MEDIA_TOO_LARGE'
          ? error
          : reserved < limit
            ? new DomainError('media_size_mismatch', 413, 'The file exceeds its reserved size')
            : tooLarge(attachment);
      // Another upload of this attachment may have been accepted meanwhile: its files stay.
      // Without a connection the slot is left to expire, and the client still learns the real cause.
      await attachments
        .withAttachmentLock(attachment.id, async (client) => {
          const latest = await attachments.findById(attachment.id, { client });
          if (latest?.internalState === 'uploading') await abandon(attachment, failure, client);
        })
        .catch(() => {});
      throw failure;
    } finally {
      clearTimeout(timer);
      receivingTotal -= 1;
      const left = (receiving.get(ownerId) ?? 1) - 1;
      if (left > 0) receiving.set(ownerId, left);
      else receiving.delete(ownerId);
    }
  }

  function sizeLimit(attachment: Attachment): number {
    const kind = attachmentKind(attachment);
    if (kind === 'image') return maxUploadBytes;
    return kind === 'diagnostics' ? DIAGNOSTICS_MAX_BYTES : CHAT_FILE_MAX_BYTES;
  }

  function tooLarge(attachment: Attachment): DomainError {
    const kind = attachmentKind(attachment);
    if (kind === 'image') return imageTooLarge();
    return kind === 'diagnostics' ? diagnosticsTooLarge() : chatFileTooLarge();
  }

  async function abandon(attachment: Attachment, error: unknown, client: pg.PoolClient): Promise<void> {
    const code = codeOf(error);
    const kind = attachmentKind(attachment);
    const fallback =
      kind === 'image' ? 'media_invalid_image' : kind === 'diagnostics' ? 'media_diagnostics_invalid' : 'media_error';
    await files.removeAttachment(attachment.id).catch(() => {});
    await attachments.markFailed(attachment.id, code || fallback, client).catch(() => {});
  }

  // Both file kinds become ready in one transaction. Only diagnostics need content validation.
  async function acceptFile(
    attachment: Attachment,
    received: ReceivedMedia,
    mimeType: string | undefined,
    originalName: string | undefined,
    client: pg.PoolClient
  ): Promise<PublicAttachment | null> {
    const { id } = attachment;
    const diagnostics = attachmentKind(attachment) === 'diagnostics';
    if (received.bytes === 0) {
      throw diagnostics
        ? invalidDiagnostics('The diagnostics file is empty')
        : new DomainError('media_size_invalid', 413, 'The chat file is empty');
    }
    if (attachment.reservedBytes && received.bytes > attachment.reservedBytes) {
      throw new DomainError('media_size_mismatch', 413, 'The file exceeds its reserved size');
    }
    await received.commit();
    if (attachmentVoice(attachment)) await assertVoiceContainer(id, attachment.metadata.claimedMimeType);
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
        { bytes: received.bytes, originalStorageKey: received.key, originalName: name, mimeType: type },
        tx
      );
      if (!accepted) throw new DomainError('media_state_conflict', 409, 'Attachment upload was superseded');
      return accepted;
    });
    return publicAttachment(ready);
  }

  async function acceptImage(
    attachment: Attachment,
    received: ReceivedMedia,
    mimeType: string | undefined,
    originalName: string | undefined,
    client: pg.PoolClient
  ): Promise<PublicAttachment | null> {
    const { id } = attachment;
    if (attachment.reservedBytes && received.bytes > attachment.reservedBytes) {
      throw new DomainError('media_size_mismatch', 413, 'Image exceeds its reserved size');
    }
    await received.commit();
    const image = await inspectOriginal(id, mimeType);
    const name =
      attachment.context === 'dm'
        ? originalName?.split(/[\\/]/).at(-1)?.replaceAll('\0', '').trim().slice(0, 255)
        : undefined;
    const updated = await attachments.markUploaded(
      id,
      {
        mimeType: image.mimeType,
        bytes: received.bytes,
        width: image.width,
        height: image.height,
        originalStorageKey: received.key,
        originalName: name
      },
      client
    );
    if (!updated) throw new DomainError('media_state_conflict', 409, 'Attachment upload was superseded');
    await jobRepository.enqueue(id, { client });
    return publicAttachment(updated);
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
    const reserved = await owned(id, ownerId);
    if (reserved.internalState !== 'uploading') stream.resume?.();
    if (isAccepted(reserved)) return publicAttachment(reserved);

    // The client sets the pace of the body, so it is received before the lock:
    // the lock holds a pooled connection, and a few slow uploads would take them all.
    const received = await receiveBody(reserved, ownerId, stream);
    try {
      return await attachments.withAttachmentLock(id, async (client) => {
        const attachment = await owned(id, ownerId, client);
        if (isAccepted(attachment)) return publicAttachment(attachment);
        const accept = attachmentKind(attachment) === 'image' ? acceptImage : acceptFile;
        try {
          return await accept(attachment, received, mimeType, originalName, client);
        } catch (error) {
          await abandon(attachment, error, client);
          throw error;
        }
      });
    } finally {
      await received.discard();
    }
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
