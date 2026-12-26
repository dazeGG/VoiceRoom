// Attachments for chat and direct messages: a slot is reserved, the bytes
// uploaded, the server processes them, and the message then binds the ready
// attachment. The files themselves are served as binary.
//
// Chat files and the diagnostics report are stored as originals and served
// as downloads. The report can only be sent to the official account.

import { Type, type Static } from 'typebox';
import { Nullable, Ok } from './http.ts';

export const AttachmentContext = Type.Union([Type.Literal('room'), Type.Literal('dm')]);
export type AttachmentContext = Static<typeof AttachmentContext>;

export const AttachmentState = Type.Union([
  Type.Literal('pending'),
  Type.Literal('processing'),
  Type.Literal('ready'),
  Type.Literal('failed'),
  Type.Literal('deleted')
]);
export type AttachmentState = Static<typeof AttachmentState>;

export const AttachmentKind = Type.Union([Type.Literal('image'), Type.Literal('diagnostics'), Type.Literal('file')]);
export type AttachmentKind = Static<typeof AttachmentKind>;

export const CHAT_FILE_MAX_BYTES = 25 * 1024 * 1024;

const RISKY_FILE_EXTENSIONS = new Set(
  'exe scr com pif bat cmd msi msix msp appx appxbundle ps1 psm1 vbs vbe js jse wsf wsh hta cpl lnk url reg jar dll sys app dmg pkg command sh run desktop apk iso img vhd vhdx'.split(
    ' '
  )
);

/** Whether the file's last extension identifies an executable, script or disk image. */
export function isRiskyFileName(name: string): boolean {
  // Windows may discard trailing dots and spaces when saving a file.
  const normalized = name.replace(/[ .]+$/u, '');
  const dot = normalized.lastIndexOf('.');
  return dot >= 0 && RISKY_FILE_EXTENSIONS.has(normalized.slice(dot + 1).toLowerCase());
}

/**
 * A voice message is a `file` attachment of a direct message that also carries
 * `voice`, so clients that do not know the field show an ordinary file.
 */
export const VOICE_MIME_TYPES = ['audio/mp4', 'audio/webm', 'audio/ogg'] as const;
export const VOICE_MAX_DURATION_MS = 10 * 60 * 1000;
export const VOICE_MAX_PEAKS = 64;
export const VOICE_PEAK_MAX = 100;

/**
 * The recorder's description of a voice message: 1..VOICE_MAX_DURATION_MS
 * milliseconds and 1..VOICE_MAX_PEAKS integer loudness peaks 0..VOICE_PEAK_MAX.
 * The media service enforces the bounds and names what is wrong.
 */
export const VoiceNote = Type.Object({ durationMs: Type.Number(), peaks: Type.Array(Type.Number()) });
export type VoiceNote = Static<typeof VoiceNote>;

/** The diagnostics file: plain text, at most 512 KiB, named by the moment it was built. */
export const DIAGNOSTICS_MIME_TYPE = 'text/plain';
export const DIAGNOSTICS_MAX_BYTES = 512 * 1024;
/** `voiceroom-diagnostics-<yyyy-mm-dd>-<hhmm>.txt`, optionally with seconds. */
export const DIAGNOSTICS_FILE_NAME_PATTERN = /^voiceroom-diagnostics-\d{4}-\d{2}-\d{2}-\d{4}(\d{2})?\.txt$/;

/** The diagnostics file name for a local moment, e.g. `voiceroom-diagnostics-2026-11-27-1402.txt`. */
export function diagnosticsFileName(at: Date): string {
  const two = (value: number) => String(value).padStart(2, '0');
  const date = `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}`;
  return `voiceroom-diagnostics-${date}-${two(at.getHours())}${two(at.getMinutes())}.txt`;
}

/** An attachment as its owner sees it while composing a message. */
export const AttachmentDraft = Type.Object({
  id: Type.String(),
  context: AttachmentContext,
  state: AttachmentState,
  mimeType: Nullable(Type.String()),
  bytes: Nullable(Type.Number()),
  width: Nullable(Type.Number()),
  height: Nullable(Type.Number()),
  failureCode: Nullable(Type.String()),
  createdAt: Nullable(Type.Number()),
  updatedAt: Nullable(Type.Number()),
  /** Absent from servers before 1.6.0, which take images only. */
  kind: Type.Optional(AttachmentKind),
  /** The stored file name; null for an image or a file without a name yet. */
  name: Type.Optional(Nullable(Type.String())),
  /** Present on a voice message only. */
  voice: Type.Optional(VoiceNote)
});
export type AttachmentDraft = Static<typeof AttachmentDraft>;

export const AttachmentAnswer = Ok({ attachment: AttachmentDraft });
export type AttachmentAnswer = Static<typeof AttachmentAnswer>;

/** The service names what is wrong with a slot request, so every field is optional here. */
export const CreateAttachmentBody = Type.Object({
  context: Type.Optional(Type.String()),
  clientRequestId: Type.Optional(Type.String()),
  bytes: Type.Optional(Type.Number()),
  /** `file` reserves a chat file, `diagnostics` a report. Defaults to `image`. */
  kind: Type.Optional(Type.String()),
  /** The original file name, supplied by the browser. */
  name: Type.Optional(Type.String()),
  /**
   * The browser's claimed MIME type. For display only, except on a voice
   * message, where it must be one of VOICE_MIME_TYPES and match the bytes.
   */
  mimeType: Type.Optional(Type.String()),
  /** Marks a `file` in a direct message as a voice message. */
  voice: Type.Optional(VoiceNote)
});

export const AttachmentVariantParams = Type.Object({ id: Type.String(), variant: Type.String() });
export const AttachmentVariantQuery = Type.Object({ download: Type.Optional(Type.String()) });

export const ImageKeyParams = Type.Object({ key: Type.String() });
