// How the room chat lays its messages out: one section per calendar day, and
// within a day the bursts of one author (under five minutes apart) share one
// avatar, name and time. Pure, so the layout rules are tested without a DOM.

import { t } from '@/shared/i18n';
import type { HatId } from '@voiceroom/shared/contracts/hats';
import type { PublicPeer } from '@voiceroom/shared/contracts/rooms';
import type { ChatMessage } from '@/api/rooms';
import { dayKey, formatChatDayLabel, isSameDay } from '@/shared/utils/chat-date';
import { getAvatarPresentation } from '@voiceroom/ui/avatar-presentation';

const BURST_GAP_MS = 5 * 60 * 1000;

export interface ChatGroup {
  key: string;
  name: string;
  peerId: string;
  /** The author's account, for the mark by the name; null for a guest. */
  authorUserId: string | null;
  self: boolean;
  avatarBackground: string;
  avatarForeground: string;
  avatarUrl: string | null;
  /** The hat the author wears; the server sends none outside the season. */
  hat: HatId | null;
  createdAt: number;
  /** Never empty: a group starts with its first message. */
  messages: [ChatMessage, ...ChatMessage[]];
}

export interface ChatDay {
  key: string;
  label: string;
  groups: ChatGroup[];
}

/**
 * Whether an own message written at `at` goes on in the run of `last`, the
 * newest message shown, when that one is the reader's own.
 */
export function continuesOwnRun(last: ChatMessage, at: number): boolean {
  return isSameDay(last.createdAt, at) && at - last.createdAt < BURST_GAP_MS;
}

export function buildChatDays(items: ChatMessage[], isOwn: (message: ChatMessage) => boolean): ChatDay[] {
  const result: ChatDay[] = [];
  for (const message of items) {
    let day = result.at(-1);
    if (!day || !isSameDay(Number(day.key), message.createdAt)) {
      day = { key: dayKey(message.createdAt), label: formatChatDayLabel(message.createdAt), groups: [] };
      result.push(day);
    }

    const author = message.name || t('Гость');
    const last = day.groups.at(-1);
    const sameAuthor = last && last.peerId === message.peerId && last.name === author;
    const close = last && message.createdAt - (last.messages.at(-1)?.createdAt ?? 0) < BURST_GAP_MS;
    if (last && sameAuthor && close) {
      last.messages.push(message);
      continue;
    }
    const self = isOwn(message);
    const avatar = getAvatarPresentation({
      avatarAccent: message.avatarAccent || undefined,
      avatarColorKey: message.avatarColorKey,
      avatarUrl: message.avatarUrl || undefined,
      isLocal: self,
      name: author
    });
    day.groups.push({
      key: message.id,
      name: author,
      peerId: message.peerId,
      authorUserId: message.authorUserId || null,
      self,
      avatarBackground: avatar.background,
      avatarForeground: avatar.foreground,
      avatarUrl: avatar.src,
      hat: message.hat ?? null,
      createdAt: message.createdAt,
      messages: [message]
    });
  }
  return result;
}

/**
 * Messages show their author's current profile. When the room broadcasts a
 * changed peer, the messages it wrote (as that peer, or as the same account
 * from another peer) take the new name and avatar. Answers null when nothing
 * shown is out of date, so the caller can skip a re-render.
 */
export function restampAuthor(messages: ChatMessage[], peer: PublicPeer): ChatMessage[] | null {
  const authored = (message: ChatMessage) =>
    message.peerId === peer.id || Boolean(peer.accountUserId && message.authorUserId === peer.accountUserId);
  const stale = (message: ChatMessage) =>
    message.name !== peer.name ||
    message.avatarUrl !== peer.avatarUrl ||
    message.avatarAccent !== peer.avatarAccent ||
    (peer.hat !== undefined && (message.hat ?? null) !== peer.hat) ||
    (Boolean(peer.avatarColorKey) && message.avatarColorKey !== peer.avatarColorKey);
  if (!messages.some((message) => authored(message) && stale(message))) return null;
  return messages.map((message) =>
    authored(message)
      ? {
          ...message,
          name: peer.name || message.name,
          avatarAccent: peer.avatarAccent,
          avatarColorKey: peer.avatarColorKey || message.avatarColorKey,
          avatarUrl: peer.avatarUrl,
          ...(peer.hat !== undefined && { hat: peer.hat })
        }
      : message
  );
}

/** Whether the message mentions this account, so the reader's row stands out. */
export function mentionsUser(message: ChatMessage, userId: string | undefined): boolean {
  if (!userId || message.content?.version !== 1) return false;
  return message.content.segments.some((segment) => segment.type === 'mention' && segment.userId === userId);
}

/**
 * The recent window after the server's latest messages: known ids take the
 * server's copy (edits missed while disconnected), new ones are added, and
 * messages appended locally outside the window stay.
 */
export function mergeLatestWindow(shown: ChatMessage[], latest: ChatMessage[]): ChatMessage[] {
  const known = new Set(shown.map((item) => item.id));
  const latestById = new Map(latest.map((item) => [item.id, item]));
  const incoming = latest.filter((item) => item?.id && !known.has(item.id));
  return [...shown.map((item) => latestById.get(item.id) ?? item), ...incoming].sort(
    (a, b) => a.createdAt - b.createdAt
  );
}
