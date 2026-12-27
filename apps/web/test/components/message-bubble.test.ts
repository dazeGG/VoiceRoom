// One message renders the same parts in the room and direct chats; the variant
// only changes its class names and where the pictures sit against the text.

import { fireEvent, screen } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { cleanup } from '@testing-library/vue';
import { expect, test, vi } from 'vitest';
import type { Attachment } from '@voiceroom/shared/contracts/messages';
import { createReactionStore } from '@/shared/chat/reaction-store';
import { renderWithApp } from '../helpers/render.ts';
import { messageBubbleHarness } from './MessageBubbleHarness.ts';

const picture = {
  id: 'att-1',
  context: 'room',
  order: 0,
  mimeType: 'image/webp',
  bytes: 1000,
  width: 40,
  height: 30,
  state: 'ready',
  url: null
} as const;

const message = {
  id: 'm1',
  text: 'смотри',
  replyPreview: { messageId: 'm0', deleted: false, author: { name: 'Ада' }, text: 'что там?' },
  attachments: [picture]
};

type BubbleOptions = {
  variant?: 'chat-msg' | 'dm-msg';
  userId?: string | undefined;
  editing?: boolean;
  menuOpen?: boolean;
  mentionsMe?: boolean;
  cardText?: string;
  attachments?: Attachment[];
};

async function renderBubble(options: BubbleOptions = {}) {
  const reactions = createReactionStore();
  reactions.setConversation({ type: 'room', id: 'kitchen' });
  reactions.applyServer('m1', { emoji: '👍', count: 1, reactedByMe: false, revision: '1' });
  const handlers = { onMenu: vi.fn(), onReply: vi.fn(), onCopy: vi.fn() };
  const view = await renderWithApp(
    messageBubbleHarness({
      message: { ...message, attachments: options.attachments ?? message.attachments },
      variant: options.variant ?? 'chat-msg',
      reactions,
      userId: 'userId' in options ? options.userId : 'u1',
      ...(options.editing ? { editing: options.editing } : {}),
      ...(options.menuOpen ? { menuOpen: options.menuOpen } : {}),
      ...(options.mentionsMe ? { mentionsMe: options.mentionsMe } : {}),
      ...(options.cardText ? { cardText: options.cardText } : {}),
      ...handlers
    })
  );
  const row = view.container.querySelector<HTMLElement>('[data-message-id="m1"]');
  if (!row) throw new Error('the bubble rendered no message row');
  return { row, handlers };
}

/** The class names of the parts in the message body, in order. */
function partOrder(row: HTMLElement): string[] {
  const body = row.firstElementChild;
  return [...(body?.children ?? [])].map((part) => [...part.classList].find((name) => !name.startsWith('ui-')) ?? '');
}

test('a room message shows its quote, text, then pictures, and marks the menu and a mention', async () => {
  const { row, handlers } = await renderBubble({ menuOpen: true, mentionsMe: true });
  const user = userEvent.setup();

  expect([...row.classList]).toEqual([
    'message-bubble',
    'message-bubble--first',
    'message-bubble--context',
    'message-bubble--mentions-me'
  ]);
  expect(row.firstElementChild?.className).toBe('message-bubble__body');
  expect(partOrder(row)).toEqual(['reply-preview', 'chat-msg-content', 'attachment-mosaic', 'reaction-summary']);
  expect(screen.getByRole('button', { name: 'Добавить реакцию 👍' })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Открыть выбор эмодзи' })).toBeTruthy();

  await user.click(screen.getByRole('button', { name: 'Ответить' }));
  await user.click(screen.getByRole('button', { name: 'Копировать текст' }));
  await fireEvent.contextMenu(row);
  expect(handlers.onReply).toHaveBeenCalledTimes(1);
  expect(handlers.onCopy).toHaveBeenCalledTimes(1);
  expect(handlers.onMenu).toHaveBeenCalledTimes(1);
});

test('a direct message shows its pictures above its text in the direct-chat layout', async () => {
  const { row } = await renderBubble({ variant: 'dm-msg' });

  expect([...row.classList]).toEqual(['message-bubble', 'message-bubble--dm', 'message-bubble--first']);
  expect(row.firstElementChild?.className).toBe('message-bubble__body message-bubble__body--dm');
  expect(partOrder(row)).toEqual(['reply-preview', 'attachment-mosaic', 'chat-msg-content', 'reaction-summary']);
});

const file = (name: string): Attachment => ({
  ...picture,
  id: name,
  kind: 'file',
  name,
  mimeType: 'application/octet-stream',
  width: null,
  height: null,
  url: '/api/media/attachments/' + name + '/file'
});

test('a plain file downloads directly and a risky file offers a cancel-first confirmation alongside the images', async () => {
  const zip = file('archive.zip');
  const executable = file('setup.exe');
  await renderBubble({ attachments: [picture, zip, executable] });
  expect(screen.getByRole('button', { name: 'Открыть изображение 1 из 1' })).toBeTruthy();
  expect(screen.getByTitle('archive.zip').textContent).toBe('archive.zip');
  const plain = screen.getByRole('link', { name: 'Скачать файл' });
  expect(plain.getAttribute('href')).toBe(zip.url);
  expect(plain.getAttribute('download')).toBe(zip.name);
  document.addEventListener('click', (event) => event.preventDefault(), { once: true });
  await fireEvent.click(plain);
  expect(screen.queryByRole('dialog')).toBeNull();

  const user = userEvent.setup();
  const risky = screen.getByRole('button', { name: 'Скачать файл' });
  expect(risky.getAttribute('aria-description')).toBe(executable.name);
  await user.click(risky);
  const warning = await screen.findByRole('dialog', { name: 'Скачать файл' });
  expect(warning.textContent).toContain('Скачивайте, только если доверяете отправителю.');
  expect(document.activeElement?.textContent?.trim()).toBe('Отмена');
  const confirmedDownload = screen.getByRole('link', { name: 'Скачать' });
  expect(confirmedDownload.getAttribute('href')).toBe(executable.url);
  expect(confirmedDownload.getAttribute('download')).toBe(executable.name);
  await user.click(screen.getByRole('button', { name: 'Отмена' }));
  expect(screen.queryByRole('dialog')).toBeNull();
  await user.click(risky);
  document.addEventListener('click', (event) => event.preventDefault(), { once: true });
  await fireEvent.click(await screen.findByRole('link', { name: 'Скачать' }));
  expect(screen.queryByRole('dialog')).toBeNull();
});

test('a file renders alongside images and diagnostics without the sending capability', async () => {
  const zip = file('archive.zip');
  const diagnostics = { ...file('voiceroom-diagnostics-2026-11-28-1421.txt'), kind: 'diagnostics' as const };
  await renderBubble({ attachments: [picture, zip, diagnostics] });
  expect(screen.getByRole('button', { name: 'Открыть изображение 1 из 1' })).toBeTruthy();
  expect(screen.getAllByRole('link', { name: 'Скачать файл' }).map((link) => link.getAttribute('download'))).toEqual([
    zip.name,
    diagnostics.name
  ]);
});

test.each(['chat-msg', 'dm-msg'] as const)('a %s bubble uses the fixed-width row for each file', async (variant) => {
  const zip = file('archive.zip');
  const diagnostics = { ...file('voiceroom-diagnostics-2026-11-28-1421.txt'), kind: 'diagnostics' as const };
  const { row } = await renderBubble({ variant, attachments: [zip, diagnostics] });
  const rows = [...row.querySelectorAll('.message-bubble__file')];
  expect(rows).toHaveLength(2);
  expect(rows.map((item) => item.querySelector('a')?.getAttribute('download'))).toEqual([zip.name, diagnostics.name]);
});

test('a guest sees reactions but gets no reaction picker in the hover actions', async () => {
  const { row } = await renderBubble({ userId: undefined });
  await userEvent.hover(row);

  expect(screen.getByLabelText('Реакции на сообщение').textContent).toContain('1');
  expect(screen.queryByRole('button', { name: 'Добавить реакцию 👍' })).toBeNull();
  expect(screen.getByRole('toolbar', { name: 'Действия с сообщением' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Открыть выбор эмодзи' })).toBeNull();
});

test('the hover actions are built when the row is pointed at or reached with Tab, which lands on the first of them', async () => {
  const user = userEvent.setup();
  const { row } = await renderBubble();
  expect(screen.queryByRole('toolbar', { name: 'Действия с сообщением' })).toBeNull();
  await user.hover(row);
  expect(screen.getByRole('toolbar', { name: 'Действия с сообщением' })).toBeTruthy();
  cleanup();

  await renderBubble({ attachments: [] });
  screen.getByRole('button', { name: 'Действия с сообщением' }).focus();
  await vi.waitFor(() =>
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Открыть выбор эмодзи' }))
  );
  expect(screen.queryByRole('button', { name: 'Действия с сообщением' })).toBeNull();
});

test('the editor replaces the parts while editing, and a card replaces them for good', async () => {
  const editing = await renderBubble({ editing: true });
  expect(editing.row.querySelector('.message-editor')).toBeTruthy();
  expect(screen.queryByRole('toolbar', { name: 'Действия с сообщением' })).toBeNull();
  cleanup();

  const card = await renderBubble({ variant: 'dm-msg', cardText: 'Приглашение в комнату' });
  expect(card.row.textContent?.trim()).toBe('Приглашение в комнату');
  expect(screen.queryByRole('toolbar', { name: 'Действия с сообщением' })).toBeNull();
});
