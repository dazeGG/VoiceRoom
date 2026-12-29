import { isRecord, textOf } from '@voiceroom/shared/guards';
import { REPLY_PREVIEW_TEXT_MAX_LENGTH, isSystemCard } from '@voiceroom/shared/messaging-send';
import type { ReplyPreview } from '@voiceroom/shared/contracts/messages';
import { epochMillis } from '../../platform/epoch-millis.ts';
import { DomainError } from '../../platform/http/domain-error.ts';

const REPLY_TOMBSTONE_TEXT = 'Сообщение недоступно';

type Loose = Record<string, unknown>;
type ReplyAuthor = NonNullable<ReplyPreview['author']>;

class ReplyTargetUnavailableError extends DomainError {
  constructor() {
    super('reply_unavailable', 409, 'Reply target is unavailable');
  }
}

// Room and direct messages, stored rows and their projections, all name
// their fields differently; the quote reads whichever is there.
function messageId(message: unknown): string {
  const value = isRecord(message) ? message : {};
  return textOf(value.id || value.messageId || value.message_id);
}

function isInvitation(message: Loose): boolean {
  const metadata = isRecord(message.metadata) ? message.metadata : {};
  return message.invite != null || metadata.kind === 'room-invite' || message.kind === 'room-invite';
}

function isReplyTargetKindAllowed(message: unknown): boolean {
  if (!isRecord(message) || !messageId(message)) return false;
  return (
    !isInvitation(message) &&
    !(isRecord(message.metadata) && message.metadata.kind === 'voice-call') &&
    message.call === undefined &&
    !isSystemCard(message.content ?? message.kind ?? message.type ?? message.metadata)
  );
}

function isUnavailable(message: unknown, now: number = Date.now()): boolean {
  if (!isRecord(message)) return true;
  if (message.deleted === true || message.deletedAt || message.deleted_at) return true;
  const expiresAt = epochMillis(message.expiresAt ?? message.expires_at);
  return expiresAt !== null && expiresAt <= now;
}

function projectAuthor(message: Loose): ReplyAuthor | undefined {
  const named = isRecord(message.author) ? message.author : {};
  const id =
    message.authorUserId ||
    message.author_user_id ||
    message.senderId ||
    message.sender_id ||
    message.peerId ||
    message.peer_id;
  const name = message.name || message.displayName || named.name || named.displayName;
  const author: ReplyAuthor = {};
  if (textOf(id)) author.id = textOf(id);
  if (textOf(name)) author.name = textOf(name);
  return Object.keys(author).length ? author : undefined;
}

function projectText(message: Loose): string | undefined {
  const value = message.text ?? message.body ?? (isRecord(message.content) ? message.content.text : undefined);
  if (typeof value !== 'string') return undefined;
  const normalized = value.trim().replace(/\s+/g, ' ');
  return normalized ? normalized.slice(0, REPLY_PREVIEW_TEXT_MAX_LENGTH) : undefined;
}

function projectReplyTombstone(pointer: unknown): ReplyPreview {
  const id = typeof pointer === 'string' ? pointer : messageId(pointer);
  return Object.freeze({
    messageId: id,
    deleted: true,
    text: REPLY_TOMBSTONE_TEXT
  });
}

function projectReplyPreview(
  message: unknown,
  { now = Date.now() }: { now?: number | undefined } = {}
): ReplyPreview | null {
  const id = messageId(message);
  if (!id || !isRecord(message)) return null;
  if (isUnavailable(message, now)) return projectReplyTombstone(id);
  if (!isReplyTargetKindAllowed(message)) return null;

  // Intentionally omit replyTo/replyPreview: previews are exactly one level.
  const preview: ReplyPreview = {
    messageId: id,
    deleted: false
  };
  const author = projectAuthor(message);
  const text = projectText(message);
  if (author) preview.author = author;
  if (text) preview.text = text;
  if (message.voice === true) preview.voice = true;
  return Object.freeze(preview);
}

// `visibility` is the caller's verdict that the sender may read the target.
async function requireReplyTarget({
  message,
  visibility,
  now = Date.now()
}: {
  message?: unknown;
  visibility?: boolean;
  now?: number;
} = {}): Promise<ReplyPreview> {
  if (!isReplyTargetKindAllowed(message) || isUnavailable(message, now)) {
    throw new ReplyTargetUnavailableError();
  }

  if (visibility !== true) throw new ReplyTargetUnavailableError();

  const preview = projectReplyPreview(message, { now });
  if (!preview) throw new ReplyTargetUnavailableError();
  return preview;
}

export { projectReplyPreview, projectReplyTombstone, requireReplyTarget };
