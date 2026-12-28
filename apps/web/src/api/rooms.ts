import { guestBrowserId } from '../entities/room/guest-id';
import { t } from '@/shared/i18n';
import { Done } from '@voiceroom/shared/contracts/http';
import type { Static } from 'typebox';
import {
  DeleteRoomMessageBody,
  EditRoomMessageBody,
  MessageDeleted,
  PostRoomMessageBody,
  ReadBody,
  RoomChat,
  RoomHistoryPage,
  RoomMessageAnswer,
  RoomRead,
  type Attachment,
  type HistoryMode,
  type MessageContent,
  type ReactionSummary,
  type ReplyPointer,
  type RoomHistoryMessage,
  type RoomMessage
} from '@voiceroom/shared/contracts/messages';
import {
  CreateRoomBody,
  PeerBanned,
  PeerTargetBody,
  RenameRoomBody,
  RoomCard,
  RoomCreated,
  RoomMediaSettings,
  RoomStatus as RoomStatusAnswer,
  ServerMuteBody,
  ServerMuted,
  UpdateRoomMediaRegionBody,
  type LobbyRoom,
  type PublicPeer
} from '@voiceroom/shared/contracts/rooms';
import { RingBody } from '@voiceroom/shared/contracts/social';
import type { PeerSession } from '@voiceroom/call/engine/core/types';
import { api, orNull } from './client';
import { createRoomProof } from './pow';
import type { ReplyTarget } from '@/shared/chat/reply-store';
import type { RoomMessageContentV1 } from '@voiceroom/shared/room-message-content';
import { projectRoomMessageContent } from '@voiceroom/shared/room-message-content';

/** The lobby card: the rename answer, the room list and the room.updated event. */
export type RoomSummary = LobbyRoom;

/** The public status card of a room that exists. */
export type RoomStatus = Omit<RoomStatusAnswer, 'ok'>;

/** A read-only view of a current room occupant. */
export type RoomPeer = PublicPeer;

async function roomAvatarRequest(roomId: string, method: 'POST' | 'DELETE', file?: Blob): Promise<RoomSummary> {
  let body: FormData | undefined;
  if (file) {
    body = new FormData();
    body.append('avatar', file, 'avatar.webp');
  }
  const url = `/api/rooms/${encodeURIComponent(roomId)}/avatar`;
  const fallback = t('Не удалось обновить аватар комнаты');
  const answer =
    method === 'POST'
      ? await api.post(url, RoomCard, body, { fallback })
      : await api.delete(url, RoomCard, undefined, { fallback });
  return answer.room;
}

export const uploadRoomAvatar = (roomId: string, file: Blob): Promise<RoomSummary> =>
  roomAvatarRequest(roomId, 'POST', file);
export const deleteRoomAvatar = (roomId: string): Promise<RoomSummary> => roomAvatarRequest(roomId, 'DELETE');

/**
 * A room message as the chat UI holds it: the contract's RoomMessage with the
 * expiry always set and the history cursors when the message came from a page.
 */
export type ChatMessage = Omit<
  RoomMessage,
  'expiresAt' | 'content' | 'attachments' | 'linkPreview' | 'replyTo' | 'replyPreview'
> & {
  expiresAt: number;
  linkPreview?: RoomMessage['linkPreview'] | undefined;
  content?: MessageContent | undefined;
  cursor?: string | undefined;
  readCursor?: string | undefined;
  attachments?: Attachment[] | undefined;
  replyTo?: ReplyPointer | undefined;
  replyPreview?: ReplyTarget | undefined;
  /** The reactions a history page carried; realtime keeps the reaction store current after that. */
  reactions?: ReactionSummary[] | undefined;
};

/** A message that never expires shows no countdown. */
const NEVER = Number.MAX_SAFE_INTEGER;

export function chatMessageFromRoomMessage(message: RoomMessage): ChatMessage {
  return {
    ...message,
    expiresAt: message.expiresAt ?? NEVER,
    content: message.content ?? undefined,
    replyTo: message.replyTo ?? undefined,
    replyPreview: message.replyPreview ?? undefined
  };
}

export type RoomChatHistoryPage = Omit<RoomHistoryPage, 'messages'> & { messages: ChatMessage[] };

export interface HistoryPageRequest {
  mode?: HistoryMode;
  cursor?: string;
  limit?: number;
  signal?: AbortSignal;
  messageId?: string;
}

/** The newest messages come a screenful and more; earlier ones in smaller pages, which render without a pause. */
export const historyPageSize = (mode: HistoryMode | undefined): number => (mode === 'before' ? 25 : 50);

export async function createRoom(options: Omit<CreateRoomBody, 'proof'> = {}): Promise<string> {
  const proof = await createRoomProof();
  const guestId = guestBrowserId();
  const room = await api.post(
    '/api/rooms',
    RoomCreated,
    {
      isStatic: Boolean(options.isStatic),
      name: options.name ?? '',
      proof,
      ...(options.button && { button: options.button }),
      ...(guestId && { guestId })
    },
    { bodySchema: CreateRoomBody }
  );
  return room.roomId;
}

export async function updateRoom(roomId: string, options: Required<RenameRoomBody>): Promise<RoomSummary> {
  const payload = await api.put(
    `/api/rooms/${encodeURIComponent(roomId)}`,
    RoomCard,
    { name: options.name },
    { bodySchema: RenameRoomBody }
  );
  return payload.room;
}

function mediaRegionHeaders(session: PeerSession | undefined): Record<string, string> | undefined {
  return session ? { 'x-vr-peer-id': session.peerId, 'x-vr-session-token': session.sessionToken } : undefined;
}

export function fetchRoomMediaSettings(roomId: string, session?: PeerSession, signal?: AbortSignal) {
  return api.get(`/api/rooms/${encodeURIComponent(roomId)}/media-region`, RoomMediaSettings, {
    headers: mediaRegionHeaders(session),
    signal
  });
}

export function updateRoomMediaRegion(roomId: string, input: UpdateRoomMediaRegionBody, session?: PeerSession) {
  return api.patch(`/api/rooms/${encodeURIComponent(roomId)}/media-region`, RoomMediaSettings, input, {
    bodySchema: UpdateRoomMediaRegionBody,
    headers: mediaRegionHeaders(session)
  });
}

export async function deleteRoom(roomId: string): Promise<void> {
  await api.delete(`/api/rooms/${encodeURIComponent(roomId)}`, Done);
}

export async function ringRoomFriend(roomId: string, userId: string): Promise<void> {
  await api.post(`/api/rooms/${encodeURIComponent(roomId)}/ring`, Done, { userId }, { bodySchema: RingBody });
}

export async function kickRoomPeer(roomId: string, peerId: string): Promise<void> {
  await api.post(`/api/rooms/${encodeURIComponent(roomId)}/kick`, Done, { peerId }, { bodySchema: PeerTargetBody });
}

export async function setRoomPeerServerMute(roomId: string, peerId: string, muted: boolean): Promise<void> {
  await api.post(
    `/api/rooms/${encodeURIComponent(roomId)}/server-mute`,
    ServerMuted,
    { peerId, muted },
    { bodySchema: ServerMuteBody }
  );
}

export async function banRoomPeer(roomId: string, peerId: string): Promise<string> {
  const payload = await api.post(
    `/api/rooms/${encodeURIComponent(roomId)}/ban`,
    PeerBanned,
    { peerId },
    { bodySchema: PeerTargetBody }
  );
  return payload.banId;
}

export async function undoRoomBan(roomId: string, banId: string): Promise<void> {
  await api.delete(`/api/rooms/${encodeURIComponent(roomId)}/bans/${encodeURIComponent(banId)}`, Done);
}

export async function fetchRoomStatus(roomId: string): Promise<RoomStatus | null> {
  const answer = await orNull(
    api.get(`/api/rooms/${encodeURIComponent(roomId)}`, RoomStatusAnswer, {
      fallback: t('Не удалось проверить комнату')
    })
  );
  if (!answer) return null;
  const { ok: _ok, ...status } = answer;
  return status;
}

export async function fetchRoomChat(roomId: string): Promise<ChatMessage[]> {
  return (await api.get(`/api/rooms/${encodeURIComponent(roomId)}/chat`, RoomChat)).messages.map(
    chatMessageFromRoomMessage
  );
}

export async function fetchRoomChatPage(
  roomId: string,
  request: HistoryPageRequest = {}
): Promise<RoomChatHistoryPage> {
  const params = new URLSearchParams({
    mode: request.mode ?? 'latest',
    limit: String(request.limit ?? historyPageSize(request.mode))
  });
  if (request.cursor) params.set('cursor', request.cursor);
  if (request.messageId) params.set('messageId', request.messageId);
  const page = await api.get(`/api/rooms/${encodeURIComponent(roomId)}/chat/history?${params}`, RoomHistoryPage, {
    signal: request.signal,
    fallback: t('Не удалось загрузить историю комнаты')
  });
  return { ...page, messages: page.messages.map((message) => roomMessageFromHistory(roomId, message)) };
}

function roomMessageFromHistory(roomId: string, message: RoomHistoryMessage): ChatMessage {
  const { author, content } = message;
  const structured = 'version' in content ? content : undefined;
  return {
    id: message.id,
    roomId,
    authorUserId: author.userId,
    peerId: author.peerId,
    name: author.name || t('Гость'),
    avatarColorKey: author.avatarColorKey ?? '',
    avatarUrl: author.avatarUrl,
    avatarAccent: author.avatarAccent,
    hat: author.hat ?? null,
    text: projectRoomMessageContent(content, 'text' in content ? content.text : ''),
    content: structured,
    createdAt: message.createdAt ?? Date.now(),
    editedAt: message.editedAt ?? null,
    expiresAt: message.expiresAt ?? NEVER,
    cursor: message.cursor,
    readCursor: message.readCursor,
    attachments: message.attachments,
    linkPreview: message.linkPreview,
    replyTo: message.replyTo ?? undefined,
    replyPreview: message.replyPreview ?? undefined,
    reactions: message.reactions
  };
}

export async function markRoomChatRead(roomId: string, cursor?: string): Promise<string | undefined> {
  return (
    await api.post(`/api/rooms/${encodeURIComponent(roomId)}/read`, RoomRead, cursor ? { cursor } : {}, {
      bodySchema: ReadBody
    })
  ).cursor;
}

// The outbox passes an unset content or reply as undefined; neither goes out.
export async function postRoomChat(
  roomId: string,
  {
    content,
    replyTo,
    ...body
  }: Omit<PostRoomMessageBody, 'content' | 'replyTo'> & {
    content?: RoomMessageContentV1 | undefined;
    replyTo?: ReplyPointer | undefined;
  }
): Promise<ChatMessage> {
  const payload = await api.post(
    `/api/rooms/${encodeURIComponent(roomId)}/chat`,
    RoomMessageAnswer,
    {
      ...body,
      ...(content === undefined ? {} : { content }),
      ...(replyTo === undefined ? {} : { replyTo })
    },
    { bodySchema: PostRoomMessageBody }
  );
  return chatMessageFromRoomMessage(payload.message);
}

export async function deleteRoomChatMessage(
  roomId: string,
  messageId: string,
  body?: Static<typeof DeleteRoomMessageBody>
): Promise<MessageDeleted> {
  return api.delete(
    `/api/rooms/${encodeURIComponent(roomId)}/chat/${encodeURIComponent(messageId)}`,
    MessageDeleted,
    body ?? {},
    { bodySchema: DeleteRoomMessageBody }
  );
}

export async function editRoomChatMessage(
  roomId: string,
  messageId: string,
  body: Static<typeof EditRoomMessageBody>
): Promise<ChatMessage> {
  const payload = await api.patch(
    `/api/rooms/${encodeURIComponent(roomId)}/chat/${encodeURIComponent(messageId)}`,
    RoomMessageAnswer,
    body,
    { bodySchema: EditRoomMessageBody }
  );
  return chatMessageFromRoomMessage(payload.message);
}
