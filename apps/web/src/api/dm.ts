// Direct (one-to-one) messages. Mirrors the /api/dm/:userId routes.

import { t } from '@/shared/i18n';
import { Done, NoContent } from '@voiceroom/shared/contracts/http';
import {
  ConversationList,
  DirectHistoryPage,
  DirectMediaPage,
  DirectMessageAnswer,
  DirectRead,
  DirectSearchPage,
  EditDirectMessageBody,
  InviteAnswerBody,
  MessageDeleted,
  ReadBody,
  SendDirectMessageBody,
  type DirectHistoryMessage,
  type DirectMessage as DirectMessageView,
  type DirectMessageInvite,
  type ReactionSummary,
  type ReplyPointer
} from '@voiceroom/shared/contracts/messages';
import { normalizeLinkPreview } from '@voiceroom/shared/link-preview';
import type { ReplyTarget } from '@/shared/chat/reply-store';
import { historyPageSize, type HistoryPageRequest } from './rooms';
import { api } from './client';

export async function fetchConversations(signal?: AbortSignal): Promise<ConversationList['conversations']> {
  const { conversations } = await api.get('/api/dm/conversations', ConversationList, {
    signal,
    fallback: t('Не удалось загрузить чаты')
  });
  return conversations;
}

export async function deleteDirectConversation(peerId: string): Promise<void> {
  await api.delete(`/api/dm/${encodeURIComponent(peerId)}`, NoContent, undefined, {
    fallback: t('Не удалось удалить переписку')
  });
}

// A room invitation embedded in a message: rendered as an actionable card in
// the thread instead of a text bubble. Status changes arrive as message edits.
export type { DirectMessageInvite };

/** A direct message as the thread UI holds it, with the history cursors when it came from a page. */
export type DirectMessage = Omit<
  DirectMessageView,
  'createdAt' | 'invite' | 'attachments' | 'linkPreview' | 'replyTo' | 'replyPreview'
> & {
  createdAt: number;
  attachments?: DirectMessageView['attachments'] | undefined;
  linkPreview?: DirectMessageView['linkPreview'] | undefined;
  invite?: DirectMessageInvite | null | undefined;
  cursor?: string | undefined;
  readCursor?: string | undefined;
  replyTo?: ReplyPointer | undefined;
  replyPreview?: ReplyTarget | undefined;
  /** The reactions a history page carried; realtime keeps the reaction store current after that. */
  reactions?: ReactionSummary[] | undefined;
};

export function directMessageFromView(message: DirectMessageView): DirectMessage {
  return {
    ...message,
    createdAt: message.createdAt ?? Date.now(),
    replyTo: message.replyTo ?? undefined,
    replyPreview: message.replyPreview ?? undefined
  };
}

export type DirectMessageHistoryPage = Omit<DirectHistoryPage, 'messages'> & { messages: DirectMessage[] };

// Opening a thread also clears its unread badge server-side.
export async function fetchThreadPage(
  userId: string,
  request: HistoryPageRequest = {}
): Promise<DirectMessageHistoryPage> {
  const params = new URLSearchParams({
    mode: request.mode ?? 'latest',
    limit: String(request.limit ?? historyPageSize(request.mode))
  });
  if (request.cursor) params.set('cursor', request.cursor);
  if (request.messageId) params.set('messageId', request.messageId);
  const page = await api.get(`/api/dm/${encodeURIComponent(userId)}/history?${params}`, DirectHistoryPage, {
    signal: request.signal,
    fallback: t('Не удалось загрузить переписку')
  });
  return { ...page, messages: page.messages.map(directMessageFromHistory) };
}

function directMessageFromHistory(message: DirectHistoryMessage): DirectMessage {
  const metadata = message.metadata ?? {};
  const invite: DirectMessageInvite | null =
    metadata.kind === 'room-invite'
      ? {
          roomId: metadata.roomId ?? '',
          roomName: metadata.roomName ?? '',
          status: metadata.status ?? 'pending',
          expiresAt: metadata.expiresAt ?? null
        }
      : null;
  return {
    id: message.id,
    senderId: message.author.userId,
    recipientId: message.recipientId,
    body: 'text' in message.content ? message.content.text : '',
    createdAt: message.createdAt ?? Date.now(),
    editedAt: message.editedAt ?? null,
    readAt: message.readAt ?? null,
    invite,
    ...(metadata.kind === 'voice-call' && { call: metadata.call }),
    cursor: message.cursor,
    readCursor: message.readCursor,
    attachments: message.attachments,
    linkPreview: normalizeLinkPreview(message.linkPreview ?? metadata.linkPreview) ?? undefined,
    replyTo: message.replyTo ?? undefined,
    replyPreview: message.replyPreview ?? undefined,
    reactions: message.reactions
  };
}

export async function sendDirectMessage(
  userId: string,
  text: string,
  attachmentIds: string[] = [],
  replyTo?: { messageId: string },
  idempotencyKey?: string
): Promise<DirectMessage> {
  const body: SendDirectMessageBody = {
    text,
    attachmentIds,
    ...(replyTo === undefined ? {} : { replyTo }),
    ...(idempotencyKey === undefined ? {} : { idempotencyKey })
  };
  const payload = await api.post(`/api/dm/${encodeURIComponent(userId)}`, DirectMessageAnswer, body, {
    bodySchema: SendDirectMessageBody
  });
  return directMessageFromView(payload.message);
}

export async function markThreadRead(userId: string, cursor?: string): Promise<number> {
  const payload = await api.post(`/api/dm/${encodeURIComponent(userId)}/read`, DirectRead, cursor ? { cursor } : {}, {
    bodySchema: ReadBody
  });
  return payload.count ?? 0;
}

/** The recipient started a voice message; `userId` is the other person of the chat. */
export async function markVoiceListened(userId: string, attachmentId: string): Promise<void> {
  await api.post(`/api/dm/${encodeURIComponent(userId)}/voice/${encodeURIComponent(attachmentId)}/listened`, Done);
}

export async function deleteDirectMessage(userId: string, messageId: string): Promise<MessageDeleted> {
  return api.delete(
    `/api/dm/${encodeURIComponent(userId)}/messages/${encodeURIComponent(messageId)}`,
    MessageDeleted,
    undefined,
    // A deletion that waited for its undo goes out as the page closes.
    { keepalive: true }
  );
}

export async function editDirectMessage(userId: string, messageId: string, text: string): Promise<DirectMessage> {
  const payload = await api.patch(
    `/api/dm/${encodeURIComponent(userId)}/messages/${encodeURIComponent(messageId)}`,
    DirectMessageAnswer,
    { text },
    { bodySchema: EditDirectMessageBody }
  );
  return directMessageFromView(payload.message);
}

export async function respondRoomInvite(
  userId: string,
  messageId: string,
  action: 'accept' | 'decline'
): Promise<DirectMessage> {
  const payload = await api.post(
    `/api/dm/${encodeURIComponent(userId)}/invites/${encodeURIComponent(messageId)}/respond`,
    DirectMessageAnswer,
    { action },
    { bodySchema: InviteAnswerBody }
  );
  return directMessageFromView(payload.message);
}

/** Searches the account's direct messages, newest first; `peerId` keeps it to one conversation. */
export async function searchDirectMessages(
  query: string,
  { peerId, cursor, signal }: { peerId?: string | undefined; cursor?: string | undefined; signal?: AbortSignal } = {}
): Promise<DirectSearchPage> {
  const params = new URLSearchParams({ q: query });
  if (peerId) params.set('peerId', peerId);
  if (cursor) params.set('cursor', cursor);
  return api.get(`/api/dm/search?${params}`, DirectSearchPage, { signal, fallback: t('Не удалось выполнить поиск') });
}

/** A conversation's photos, newest message first. */
export async function fetchDirectMedia(
  userId: string,
  { cursor, signal }: { cursor?: string | undefined; signal?: AbortSignal } = {}
): Promise<DirectMediaPage> {
  const query = cursor ? `?${new URLSearchParams({ cursor })}` : '';
  return api.get(`/api/dm/${encodeURIComponent(userId)}/media${query}`, DirectMediaPage, {
    signal,
    fallback: t('Не удалось загрузить фото')
  });
}
