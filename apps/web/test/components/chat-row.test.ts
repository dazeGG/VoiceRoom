import { screen } from '@testing-library/vue';
import { expect, test } from 'vitest';
import type { ConversationSummary } from '@voiceroom/shared/contracts/messages';
import ChatRow from '@/features/home/components/lobby/ChatRow.vue';
import { publicUser } from '../fixtures/answers';
import { renderWithApp } from '../helpers/render';

const conversation: ConversationSummary = {
  peer: { ...publicUser({ id: 'bob', login: 'bob', displayName: 'Боб' }), badge: null },
  lastMessage: { at: Date.now(), kind: 'text', preview: 'Привет', fromMe: false },
  unreadCount: 0,
  isFriend: true,
  muted: true
};

function renderRow(inCall: boolean) {
  return renderWithApp(ChatRow, {
    props: { conversation, presence: 'online', muted: true, manualUnread: false, selected: false, inCall }
  });
}

test('a chat you are in a call with says so in place of the last message', async () => {
  await renderRow(true);
  const row = screen.getByRole('button', { name: 'Боб' });
  expect(row.textContent).toContain('В звонке');
  expect(row.textContent).not.toContain('Привет');
});

test('a chat without a call shows the last message and the muted bell', async () => {
  await renderRow(false);
  const row = screen.getByRole('button', { name: 'Боб' });
  expect(row.textContent).toContain('Привет');
  expect(row.textContent).not.toContain('В звонке');
  expect(row.contains(screen.getByRole('img', { name: 'Уведомления отключены' }))).toBe(true);
});
