import { DIAGNOSTICS_FILE_NAME_PATTERN, type AttachmentKind } from '@voiceroom/shared/contracts/media';
import { isRecord } from '@voiceroom/shared/guards';

// An attachment belongs to the account that uploaded it; only that account
// changes it or sees it before it is attached to a message.

export function ownsAttachment<Attachment extends { ownerId: string }>(
  attachment: Attachment | null | undefined,
  userId: string | null | undefined
): attachment is Attachment {
  return Boolean(attachment && userId && attachment.ownerId === userId);
}

/** The reserved kind. Legacy images have no kind in their metadata. */
export function attachmentKind(attachment: { metadata?: unknown }): AttachmentKind {
  const kind = isRecord(attachment.metadata) ? attachment.metadata.kind : undefined;
  return kind === 'file' || kind === 'diagnostics' ? kind : 'image';
}

/** The stored name of an uploaded file. */
export function attachmentFileName(attachment: { metadata?: unknown }): string | null {
  if (!isRecord(attachment.metadata)) return null;
  const name = attachment.metadata.originalName;
  if (typeof name !== 'string' || name.length === 0) return null;
  const kind = attachmentKind(attachment);
  if (kind === 'file' || (kind === 'diagnostics' && DIAGNOSTICS_FILE_NAME_PATTERN.test(name))) return name;
  return null;
}

export const DOWNLOAD_MIME_TYPE = 'application/octet-stream';
// RFC 6838 caps each part at 127 characters, so the type fits its varchar(255) column.
const MIME_TOKEN = "[a-z0-9!#$%&'*+.^_`|~-]{1,127}";
const MIME_TYPE_PATTERN = new RegExp(`^${MIME_TOKEN}/${MIME_TOKEN}$`);

export function chatFileMimeType(claim: string | undefined): string {
  const mimeType = claim?.trim().toLowerCase() ?? '';
  return MIME_TYPE_PATTERN.test(mimeType) ? mimeType : DOWNLOAD_MIME_TYPE;
}

export function chatFileName(claim: string | undefined): string {
  const basename = claim?.split(/[\\/]/).at(-1) ?? '';
  const name = basename
    .replace(/[\p{Cc}\u202a-\u202e\u2066-\u2069]/gu, '')
    .trim()
    .toWellFormed();
  if (!name || name === '.' || name === '..') return 'file';
  const maxLength = 255;
  if (name.length <= maxLength) return name;
  const dot = name.lastIndexOf('.');
  const extension = dot > 0 && name.length - dot < maxLength ? name.slice(dot) : '';
  return name.slice(0, maxLength - extension.length).replace(/[\uD800-\uDBFF]$/u, '') + extension;
}
