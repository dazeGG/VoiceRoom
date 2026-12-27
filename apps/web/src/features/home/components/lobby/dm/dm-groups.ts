// How a direct chat lays its messages out: one section per calendar day, and
// within a day the runs of consecutive messages by one sender.
import type { DirectMessage } from '@/api/dm';
import { dayKey, formatChatDayLabel, isSameDay } from '@/shared/utils/chat-date';

export interface DmGroup {
  key: string;
  fromMe: boolean;
  bubbles: [DirectMessage, ...DirectMessage[]];
}

// The date pill is sticky inside the day's own box, so the next day's pill
// pushes it away instead of piling on top of it.
export interface DmDay {
  key: string;
  label: string;
  groups: DmGroup[];
}

export function buildDmDays(messages: readonly DirectMessage[], selfId: string, unreadStartId: string): DmDay[] {
  const result: DmDay[] = [];
  let prev: DirectMessage | null = null;
  for (const message of messages) {
    let day = result.at(-1);
    if (!day || !prev || !isSameDay(prev.createdAt, message.createdAt)) {
      day = { key: dayKey(message.createdAt), label: formatChatDayLabel(message.createdAt), groups: [] };
      result.push(day);
    }
    const lastGroup = day.groups.at(-1);
    const sameRun = prev && prev.senderId === message.senderId && !prev.call && !message.call;
    if (lastGroup && sameRun && message.id !== unreadStartId) {
      lastGroup.bubbles.push(message);
    } else {
      day.groups.push({ key: message.id, fromMe: message.senderId === selfId, bubbles: [message] });
    }
    prev = message;
  }
  return result;
}

/** Whether an own message written at `at` goes on in the run of `last`, the newest one shown. */
export function continuesOwnRun(last: DirectMessage | undefined, selfId: string, at: number): boolean {
  return Boolean(last && last.senderId === selfId && !last.call && isSameDay(last.createdAt, at));
}

/** Invitations and calls are cards of their own: no menu, no reply. */
export function isOrdinaryMessage(message: DirectMessage): boolean {
  return !message.invite && !message.call;
}

export const stateOf = (message: DirectMessage): 'read' | 'sent' => (message.readAt != null ? 'read' : 'sent');
