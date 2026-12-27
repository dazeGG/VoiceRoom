// The chat list follows live messages at once, even while they keep coming
// faster than the list can be asked for again.

import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { ConversationSummary } from '@voiceroom/shared/contracts/messages';
import { useConversations } from '@/features/home/model/use-conversations';
import { authUser } from '../fixtures/users.ts';
import { stubFetch } from '../fixtures/fetch.ts';

const chat = (id: string, at: number): ConversationSummary => ({
  peer: { ...authUser({ id, login: id }), badge: null },
  lastMessage: { preview: 'old', kind: 'text', at, fromMe: false },
  unreadCount: 0,
  isFriend: true,
  muted: false
});

let answer: ConversationSummary[] = [];
beforeEach(() => {
  answer = [chat('ada', 3), chat('bob', 2), chat('eve', 1)];
  stubFetch({ 'GET /api/dm/conversations': () => ({ body: { ok: true, conversations: answer } }) });
});
const conversations = useConversations();
afterEach(() => conversations.stop());

async function loaded(): Promise<void> {
  conversations.start();
  await vi.waitFor(() => expect(conversations.loaded.value).toBe(true));
}

test('a live message moves its chat up with the new text and count before any answer', async () => {
  await loaded();
  conversations.noteMessage('eve', { preview: 'привет', at: 9, fromMe: false, unread: true });
  expect(conversations.entries.value.map(({ peer }) => peer.id)).toEqual(['eve', 'ada', 'bob']);
  expect(conversations.entries.value[0]).toMatchObject({ unreadCount: 1, lastMessage: { preview: 'привет', at: 9 } });
  conversations.noteMessage('eve', { preview: 'earlier', at: 5, fromMe: false, unread: true });
  expect(conversations.entries.value[0]?.lastMessage.preview).toBe('привет');
});

test('a refresh keeps the rows whose summary did not change', async () => {
  await loaded();
  const [ada, bob] = conversations.entries.value;
  answer = [chat('bob', 8), chat('ada', 3), chat('eve', 1)];
  await conversations.refresh();
  expect(conversations.entries.value[1]).toBe(ada);
  expect(conversations.entries.value[0]).not.toBe(bob);
});
