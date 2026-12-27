import {
  DIAGNOSTICS_FILE_NAME_PATTERN,
  VOICE_MAX_DURATION_MS,
  VOICE_MAX_PEAKS,
  VOICE_MIME_TYPES,
  VOICE_PEAK_MAX,
  type AttachmentKind,
  type VoiceNote
} from '@voiceroom/shared/contracts/media';
import { isArray, isRecord } from '@voiceroom/shared/guards';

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

export type VoiceMimeType = (typeof VOICE_MIME_TYPES)[number];

const VOICE_EXTENSIONS: Record<VoiceMimeType, string> = {
  'audio/mp4': 'm4a',
  'audio/webm': 'webm',
  'audio/ogg': 'ogg'
};

/** The allowed audio type of a claim such as `audio/webm;codecs=opus`, or null. */
export function voiceMimeType(claim: string | null | undefined): VoiceMimeType | null {
  const base = claim?.split(';')[0]?.trim().toLowerCase();
  return VOICE_MIME_TYPES.find((type) => type === base) ?? null;
}

export function voiceFileName(mimeType: VoiceMimeType): string {
  return `voice.${VOICE_EXTENSIONS[mimeType]}`;
}

function isIntegerIn(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;
}

/** A copy of the value with only its known fields, or null when it is out of bounds. */
export function parseVoiceNote(value: unknown): VoiceNote | null {
  if (!isRecord(value)) return null;
  const { durationMs, peaks } = value;
  if (!isIntegerIn(durationMs, 1, VOICE_MAX_DURATION_MS)) return null;
  if (!isArray(peaks) || peaks.length < 1 || peaks.length > VOICE_MAX_PEAKS) return null;
  if (!peaks.every((peak): peak is number => isIntegerIn(peak, 0, VOICE_PEAK_MAX))) return null;
  return { durationMs, peaks: [...peaks] };
}

/** The stored voice description of an attachment, if it is a voice message. */
export function attachmentVoice(attachment: { metadata?: unknown }): VoiceNote | null {
  return isRecord(attachment.metadata) ? parseVoiceNote(attachment.metadata.voice) : null;
}

/** Whether the first bytes are those of the claimed audio container. */
export function matchesVoiceContainer(mimeType: VoiceMimeType, head: Buffer): boolean {
  if (mimeType === 'audio/mp4') return head.toString('latin1', 4, 8) === 'ftyp';
  if (mimeType === 'audio/ogg') return head.toString('latin1', 0, 4) === 'OggS';
  // EBML also starts Matroska files; the document type tells them apart.
  return head.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3])) && head.includes('webm', 4, 'latin1');
}

/** An inclusive byte range of a stored object. */
export type ByteRange = Readonly<{ start: number; end: number }>;

/**
 * A single `Range: bytes=…` request against an object of `size` bytes. A
 * header this server does not serve as a range (absent, several ranges,
 * malformed) is null: the whole object answers it.
 */
export function parseByteRange(header: string | undefined, size: number): ByteRange | 'unsatisfiable' | null {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header?.trim() ?? '');
  if (!match) return null;
  const [, first = '', last = ''] = match;
  if (!first) {
    if (!last) return null;
    const length = Number(last);
    return length === 0 || size === 0 ? 'unsatisfiable' : { start: Math.max(0, size - length), end: size - 1 };
  }
  const start = Number(first);
  if (last && Number(last) < start) return null;
  if (start >= size) return 'unsatisfiable';
  return { start, end: last ? Math.min(Number(last), size - 1) : size - 1 };
}
