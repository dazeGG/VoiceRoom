// A theme code in a chat: the card it becomes and the dialog that applies it.

import { render, screen, within } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { createPinia, setActivePinia, type Pinia } from 'pinia';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { defineComponent, h, nextTick } from 'vue';
import { Toast } from '@voiceroom/ui-kit/components';
import type { ThemeSeed } from '@voiceroom/ui-kit/theme-colors';
import { useToastUiStore } from '@voiceroom/call/engine/core/toast-ui.store';
import type { ChatMessage } from '@/api/rooms';
import type { DirectMessage } from '@/api/dm';
import DmView from '@/features/home/components/lobby/DmView.vue';
import { LOBBY_KEY } from '@/features/home/model/lobby-context';
import { useLobbyStore } from '@/features/home/model/lobby.store';
import RoomChatMessageGroup from '@/features/room/components/RoomChatMessageGroup.vue';
import { MessageMenuState } from '@/shared/chat/message-menu-state';
import { createReactionStore } from '@/shared/chat/reaction-store';
import ThemeCard from '@/shared/theme/ThemeCard.vue';
import { encodeTheme, matchThemeCode } from '@/shared/theme/theme-code';
import { THEME_UPDATE_KEY, type ThemeUpdate } from '@/shared/theme/theme-update';
import { THEME_STORAGE_KEY, useThemeStore } from '@/shared/theme/theme.store';
import { authUser } from '../fixtures/users.ts';
import { stubFetch } from '../fixtures/fetch.ts';
import { installFakeWebSocket } from '../fixtures/fake-websocket.ts';
import { defined } from '../helpers/assert.ts';
import { stubMatchMedia } from '../helpers/match-media.ts';
import { settle, stubOverlayDom } from '../helpers/overlay-dom';

const sunset: ThemeSeed = { accent: '#ff9e6d', background: '#1d1222', radius: 14, overrides: {} };
const ice: ThemeSeed = { accent: '#66d5f7', background: '#0c0d0f', radius: 10, overrides: {} };
const CODE = encodeTheme(sunset);
const NEWER = 'VR-5228M-CVAZE-30D1W';

let pinia: Pinia;

beforeEach(() => {
  stubOverlayDom();
  stubMatchMedia();
  installFakeWebSocket();
  stubFetch({});
  localStorage.clear();
  pinia = createPinia();
  setActivePinia(pinia);
});

afterEach(() => {
  vi.restoreAllMocks();
  useThemeStore().reset('graphite-volt');
  useThemeStore().select('graphite-volt');
  localStorage.clear();
});

/** The card with the app's toast viewport beside it. */
function renderCard(
  options: { code?: string; authorName?: string; own?: boolean; update?: ThemeUpdate } = {}
): ReturnType<typeof render> {
  const match = defined(matchThemeCode(options.code ?? CODE), 'code');
  const toasts = useToastUiStore();
  return render(
    defineComponent(() => () => [
      h(ThemeCard, { match, authorName: options.authorName ?? 'Марк', own: options.own ?? false }),
      h(Toast, { toasts: toasts.items, onDismiss: (id: string) => toasts.dismissToastUi(id) })
    ]),
    { global: { plugins: [pinia], provide: options.update ? { [THEME_UPDATE_KEY]: options.update } : {} } }
  );
}

const card = () => screen.getByRole('article');
const tryButton = () => within(card()).getByRole('button', { name: 'Примерить' });

test('the card names the sender, shows the code and no colour count without overrides', () => {
  renderCard();
  expect(screen.getByRole('article', { name: 'Тема: Марк' })).toBeTruthy();
  expect(within(card()).getByText(CODE)).toBeTruthy();
  expect(within(card()).queryByText(/Своих цветов/)).toBeNull();
  expect(tryButton()).toBeTruthy();
});

test('the card counts own colours and calls your own theme yours', () => {
  renderCard({ own: true, code: encodeTheme({ ...sunset, overrides: { bg: '#101010', text: '#eeeeee' } }) });
  expect(screen.getByRole('article', { name: 'Ваша тема' })).toBeTruthy();
  expect(within(card()).getByText('Своих цветов: 2')).toBeTruthy();
});

test('the active theme is marked instead of offered', () => {
  useThemeStore().select('graphite-ice');
  renderCard({ code: encodeTheme(ice) });
  expect(within(card()).getByText('Включена')).toBeTruthy();
  expect(within(card()).queryByRole('button', { name: 'Примерить' })).toBeNull();
});

test('a newer code has no picture, and a button only when an update can be applied', async () => {
  const apply = vi.fn();
  const view = renderCard({ code: NEWER });
  expect(within(card()).getByText('Создана в более новой версии')).toBeTruthy();
  expect(card().querySelector('.theme-preview')).toBeNull();
  expect(within(card()).getAllByRole('button')).toHaveLength(1);
  view.unmount();

  renderCard({ code: NEWER, update: { available: () => true, apply } });
  await userEvent.click(within(card()).getByRole('button', { name: 'Обновить VoiceRoom' }));
  expect(apply).toHaveBeenCalledTimes(1);
});

test('copying shows a check, and without a clipboard selects the code for Ctrl+C', async () => {
  const user = userEvent.setup();
  const writeText = vi.spyOn(navigator.clipboard, 'writeText');
  renderCard();
  await user.click(screen.getByRole('button', { name: 'Скопировать код' }));
  expect(writeText).toHaveBeenCalledWith(CODE);
  expect(screen.getByRole('button', { name: 'Код скопирован' })).toBeTruthy();

  writeText.mockRejectedValue(new Error('denied'));
  await user.click(screen.getByRole('button', { name: 'Код скопирован' }));
  expect(screen.getByText('Нажмите Ctrl+C')).toBeTruthy();
  expect(window.getSelection()?.toString()).toBe(CODE);
});

test('the dialog lists only what differs and the CSS note only for a theme with CSS', async () => {
  const user = userEvent.setup();
  useThemeStore().select('graphite-ice');
  renderCard();
  await user.click(tryButton());
  const dialog = await screen.findByRole('dialog', { name: 'Применить тему?' });
  expect(within(dialog).getByText('Graphite Ice', { exact: false })).toBeTruthy();
  expect(within(dialog).getByRole('slider', { name: 'Граница между старой и новой темой' })).toBeTruthy();
  const rows = within(dialog)
    .getAllByRole('listitem')
    .map((item) => item.firstElementChild?.textContent);
  expect(rows).toContain('Акцент');
  expect(rows).toContain('Скругление');
  expect(rows).not.toContain('Опасное действие');
  expect(rows).not.toContain('В сети');
  expect(within(dialog).getByText('10 → 14 px')).toBeTruthy();
  expect(within(dialog).getAllByRole('img', { name: /^Было #[\da-f]{6}, станет #[\da-f]{6}$/ })).toHaveLength(
    rows.length - 1
  );
  expect(within(dialog).queryByText(/Ваш CSS/)).toBeNull();
});

test('a renamed standard theme is still pictured by its class on the «before» side', async () => {
  const user = userEvent.setup();
  useThemeStore().update('graphite-volt', { name: 'Мой Volt' });
  renderCard();
  await user.click(tryButton());
  const dialog = await screen.findByRole('dialog');
  expect(dialog.querySelector('.theme-preview.theme--graphite-volt')).toBeTruthy();
});

test('a default line is not reported as a change, and CSS is mentioned by theme name', async () => {
  const user = userEvent.setup();
  const store = useThemeStore();
  store.add({ name: 'Мой вечер', seed: { ...ice, accent: '#ff9e6d' }, css: 'body { color: red }' });
  renderCard({ code: encodeTheme(ice) });
  await user.click(tryButton());
  const dialog = await screen.findByRole('dialog');
  const rows = within(dialog)
    .getAllByRole('listitem')
    .map((item) => item.firstElementChild?.textContent);
  expect(rows).not.toContain('Линии');
  expect(rows).not.toContain('Скругление');
  expect(within(dialog).getByText('Ваш CSS останется в теме «Мой вечер». К новой он не применится.')).toBeTruthy();
});

test('applying adds a theme named after the card, and the toast takes it back', async () => {
  const user = userEvent.setup();
  const store = useThemeStore();
  store.select('graphite-coral');
  renderCard();
  await user.click(tryButton());
  await user.click(await screen.findByRole('button', { name: 'Применить' }));

  expect(store.themes).toHaveLength(4);
  expect(store.active).toMatchObject({ name: 'Тема: Марк', standard: false, seed: sunset, css: '' });
  expect(screen.getByText('Тема применена')).toBeTruthy();
  expect(within(card()).getByText('Включена')).toBeTruthy();
  expect(screen.queryByRole('dialog')).toBeNull();
  await settle();
  expect(card().contains(document.activeElement)).toBe(true);

  await user.click(screen.getByRole('button', { name: 'Вернуть прежнюю' }));
  expect(store.active.id).toBe('graphite-coral');
  expect(store.themes).toHaveLength(3);
  expect(tryButton()).toBeTruthy();
});

test('an existing theme with the same code is selected, and undo keeps it', async () => {
  const user = userEvent.setup();
  const store = useThemeStore();
  store.add({ name: 'Закат', seed: sunset, css: '' });
  const own = store.active.id;
  store.select('graphite-volt');
  renderCard();
  await user.click(tryButton());
  await user.click(await screen.findByRole('button', { name: 'Применить' }));
  expect(store.active.id).toBe(own);
  expect(store.themes).toHaveLength(4);

  await user.click(screen.getByRole('button', { name: 'Вернуть прежнюю' }));
  expect(store.active.id).toBe('graphite-volt');
  expect(store.themes.map(({ id }) => id)).toContain(own);
});

test.each([
  ['a new theme', () => {}],
  ['a saved theme', () => useThemeStore().add({ name: 'Закат', seed: sunset, css: '' })]
])('applying %s in safe mode really shows it', async (_name, prepare) => {
  const user = userEvent.setup();
  prepare();
  sessionStorage.setItem('voiceroom.theme.safe', '1');
  const store = useThemeStore();
  const stop = store.initTheme();
  renderCard();
  expect(store.safeMode).toBe(true);
  await user.click(tryButton());
  await user.click(await screen.findByRole('button', { name: 'Применить' }));
  expect(store.safeMode).toBe(false);
  expect(getComputedStyle(document.documentElement).getPropertyValue('--vr-bg')).toBe(sunset.background);
  stop();
});

test('the code of an unchanged standard theme selects that theme', async () => {
  const user = userEvent.setup();
  const store = useThemeStore();
  renderCard({ code: encodeTheme(ice) });
  await user.click(tryButton());
  await user.click(await screen.findByRole('button', { name: 'Применить' }));
  expect(store.active.id).toBe('graphite-ice');
  expect(store.themes).toHaveLength(3);
});

test('a full storage is reported instead of a success', async () => {
  const user = userEvent.setup();
  renderCard();
  await user.click(tryButton());
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw new Error('quota');
  });
  await user.click(await screen.findByRole('button', { name: 'Применить' }));
  expect(screen.getByText('Не удалось сохранить тему на устройстве')).toBeTruthy();
  expect(screen.queryByText(/Тема применена/)).toBeNull();
});

test('the keyboard opens the dialog, and closing it returns to «Примерить»', async () => {
  const user = userEvent.setup();
  renderCard();
  tryButton().focus();
  await user.keyboard('{Enter}');
  await screen.findByRole('dialog');
  await user.keyboard('{Escape}');
  await settle();
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(document.activeElement).toBe(tryButton());

  await user.keyboard('{Enter}');
  await user.click(await screen.findByRole('button', { name: 'Отмена' }));
  await settle();
  expect(document.activeElement).toBe(tryButton());
  expect(localStorage.getItem(THEME_STORAGE_KEY)).toBeNull();
});

function roomMessage(text: string): ChatMessage {
  return {
    authorUserId: null,
    avatarAccent: null,
    avatarColorKey: 'blue',
    avatarUrl: null,
    createdAt: 1_000,
    editedAt: null,
    expiresAt: 0,
    id: 'm1',
    name: 'Марк',
    peerId: 'mark',
    roomId: 'room',
    text,
    attachments: []
  };
}

function renderRoomGroup(message: ChatMessage, self = false) {
  const reactions = createReactionStore();
  reactions.setConversation({ type: 'room', id: 'room' });
  const menu = new MessageMenuState<ChatMessage>({ reactions, messages: () => [message] });
  const view = render(RoomChatMessageGroup, {
    props: {
      group: {
        key: message.id,
        name: message.name,
        peerId: message.peerId,
        authorUserId: null,
        self,
        avatarBackground: '#000',
        avatarForeground: '#fff',
        avatarUrl: null,
        hat: null,
        createdAt: message.createdAt,
        messages: [message]
      },
      canOpenProfile: false,
      menu,
      reactions,
      onSaveEdit: async () => {},
      onMention: () => {}
    },
    global: { plugins: [pinia] }
  });
  return { ...view, menu };
}

test('a room message keeps the words around the code and shows one card for the first', () => {
  const second = encodeTheme(ice);
  const view = renderRoomGroup(roomMessage(`Вот моя ${CODE} и вторая ${second}`));
  expect(screen.getAllByRole('article')).toHaveLength(1);
  expect(within(card()).getByText(CODE)).toBeTruthy();
  const text = view.container.querySelector('.room-chat-group__content')?.textContent;
  expect(text).toBe(`Вот моя и вторая ${second}`);
});

test('a room message that is only a code shows only the card; editing keeps the code', async () => {
  const view = renderRoomGroup(roomMessage(CODE), true);
  expect(screen.getByRole('article', { name: 'Ваша тема' })).toBeTruthy();
  expect(view.container.querySelector('.room-chat-group__content')).toBeNull();

  view.menu.edit('m1');
  await nextTick();
  expect(screen.getByRole('textbox').textContent).toBe(CODE);
});

test('a typo stays text without a card', () => {
  const typo = CODE.slice(0, -1) + (CODE.endsWith('2') ? '3' : '2');
  const view = renderRoomGroup(roomMessage(`тема ${typo}`));
  expect(screen.queryByRole('article')).toBeNull();
  expect(view.container.querySelector('.room-chat-group__content')?.textContent).toBe(`тема ${typo}`);
});

test('a direct message shows the card, and copying still takes the whole message', async () => {
  const user = userEvent.setup();
  const writeText = vi.spyOn(navigator.clipboard, 'writeText');
  const self = authUser({ id: 'me', login: 'me', displayName: 'Я' });
  const lobby = useLobbyStore(pinia);
  lobby.view = 'dm';
  lobby.selectedFriendId = 'mark';
  lobby.thread.peer = authUser({ id: 'mark', login: 'mark', displayName: 'Марк' });
  const message: DirectMessage = {
    id: '1',
    senderId: 'mark',
    recipientId: 'me',
    body: `Вот код моей темы ${CODE}`,
    createdAt: 1_000,
    editedAt: null,
    readAt: null,
    invite: null
  };
  lobby.thread.messages = [message];
  const view = render(DmView, { props: { self }, global: { plugins: [pinia], provide: { [LOBBY_KEY]: lobby } } });
  await nextTick();

  expect(screen.getByRole('article', { name: 'Тема: Марк' })).toBeTruthy();
  expect(view.container.querySelector('.dm-group__content')?.textContent).toBe('Вот код моей темы');
  await user.hover(screen.getByText('Вот код моей темы'));
  await user.click(screen.getByRole('button', { name: 'Копировать текст' }));
  expect(writeText).toHaveBeenCalledWith(message.body);
});
