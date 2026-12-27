import { render, screen, within } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { createPinia, setActivePinia, type Pinia } from 'pinia';
import { nextTick } from 'vue';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { Attachment } from '@voiceroom/shared/contracts/messages';
import type { DirectMessage } from '@/api/dm';
import DmView from '@/features/home/components/lobby/DmView.vue';
import { useSessionStore } from '@/features/auth/session.store';
import { LOBBY_KEY } from '@/features/home/model/lobby-context';
import { useLobbyStore, type LobbyStore } from '@/features/home/model/lobby.store';
import { useToastsStore } from '@/features/home/model/toasts.store';
import { defined } from '../helpers/assert.ts';
import { installFakeWebSocket } from '../fixtures/fake-websocket.ts';
import { stubFetch } from '../fixtures/fetch.ts';
import { authUser } from '../fixtures/users.ts';
import { stubPlayback, voiceAttachment } from '../helpers/voice';

const self = authUser({ id: 'me', login: 'me', displayName: 'Я' });
const ada = authUser({ id: 'ada', login: 'ada', displayName: 'Ада' });

let pinia: Pinia;

function message(id: string, senderId: string, body: string, extra: Partial<DirectMessage> = {}): DirectMessage {
  const recipientId = senderId === 'me' ? 'ada' : 'me';
  return { id, senderId, recipientId, body, createdAt: 1_000, editedAt: null, readAt: null, invite: null, ...extra };
}

beforeEach(() => {
  pinia = createPinia();
  setActivePinia(pinia);
  stubFetch({});
  installFakeWebSocket();
  localStorage.clear();
  useSessionStore(pinia).setUser(self);
});

afterEach(() => {
  vi.useRealTimers();
});

async function renderPhone(
  messages: DirectMessage[],
  { portrait = true, prepare }: { portrait?: boolean; prepare?: (lobby: LobbyStore) => void } = {}
) {
  const lobby = useLobbyStore(pinia);
  lobby.view = 'dm';
  lobby.selectedFriendId = ada.id;
  lobby.thread.peer = ada;
  lobby.thread.messages = messages;
  prepare?.(lobby);
  await nextTick();
  const view = render(DmView, {
    props: { self, portrait },
    global: { plugins: [pinia], provide: { [LOBBY_KEY]: lobby } }
  });
  return { lobby, view };
}

const bubble = (text: string): HTMLElement => {
  const found = screen.getByText(text).closest<HTMLElement>('[data-vr-part="message"]');
  return defined(found, `bubble of ${text}`);
};

function tap(element: HTMLElement): void {
  const touch = { pointerType: 'touch', pointerId: 1, isPrimary: true, clientX: 100, clientY: 100 };
  element.dispatchEvent(new PointerEvent('pointerdown', { ...touch, bubbles: true }));
  element.dispatchEvent(new PointerEvent('pointerup', { ...touch, bubbles: true }));
}

async function longPress(element: HTMLElement): Promise<void> {
  vi.useFakeTimers();
  element.dispatchEvent(
    new PointerEvent('pointerdown', {
      pointerType: 'touch',
      pointerId: 1,
      isPrimary: true,
      clientX: 100,
      clientY: 100,
      bubbles: true
    })
  );
  await vi.advanceTimersByTimeAsync(500);
  vi.useRealTimers();
}

test('every own message carries its state, on a phone and on a desktop', async () => {
  const thread = [
    message('m1', 'me', 'первое', { readAt: 2_000 }),
    message('m2', 'me', 'второе'),
    message('m3', 'ada', 'ответ')
  ];
  const { view } = await renderPhone(thread);
  expect(within(bubble('первое')).getByRole('img', { name: 'Прочитано' })).toBeTruthy();
  expect(within(bubble('второе')).getByRole('img', { name: 'Отправлено' })).toBeTruthy();
  expect(within(bubble('ответ')).queryByRole('img', { name: /Отправлено|Прочитано/ })).toBeNull();
  view.unmount();

  await renderPhone(thread, { portrait: false });
  const read = screen.getByRole('img', { name: 'Прочитано' });
  expect(defined(read.closest('.dm-group__content'), 'the text it follows').textContent).toContain('первое');
  expect(screen.getAllByRole('img', { name: 'Отправлено' })).toHaveLength(1);
});

test('a desktop puts the state into a voice card and beside a message without text', async () => {
  stubPlayback();
  const voice = voiceAttachment('v1');
  const { voice: _voice, ...plain } = voiceAttachment('p1');
  const photo: Attachment = { ...plain, kind: 'image', width: 4, height: 3 };
  await renderPhone(
    [message('m1', 'me', '', { attachments: [voice] }), message('m2', 'me', '', { attachments: [photo] })],
    { portrait: false }
  );
  const [inCard, beside, ...rest] = screen.getAllByRole('img', { name: 'Отправлено' });
  expect(rest).toHaveLength(0);
  expect(defined(inCard, 'the state of the voice message').closest('.voice-message__foot')).toBeTruthy();
  expect(defined(beside, 'the state of the photo').closest('.message-bubble__state--beside')).toBeTruthy();
});

test('a desktop marks every message on its way and every failed one after its text', async () => {
  const { lobby } = await renderPhone([], { portrait: false });
  const payload = (text: string) => ({ text, attachmentIds: [], replyTo: undefined });
  lobby.outboxFor(ada.id).items = [
    {
      localId: 'a',
      attachments: [],
      createdAt: 1_000,
      seen: new Set(),
      since: 0,
      state: 'sending',
      error: '',
      payload: payload('раз')
    },
    {
      localId: 'b',
      attachments: [],
      createdAt: 1_000,
      seen: new Set(),
      since: 0,
      state: 'sending',
      error: '',
      payload: payload('два')
    },
    {
      localId: 'c',
      attachments: [],
      createdAt: 1_000,
      seen: new Set(),
      since: 0,
      state: 'failed',
      error: 'Ошибка',
      payload: payload('упало')
    }
  ];
  const list = await screen.findByRole('list', { name: 'Неотправленные сообщения' });
  expect(within(list).getAllByRole('img', { name: 'Отправляется' })).toHaveLength(2);
  expect(within(list).getAllByRole('img', { name: 'Не отправлено' })).toHaveLength(1);
  expect(within(within(list).getByRole('alert')).getByRole('button', { name: 'Повторить' })).toBeTruthy();
});

test('a phone marks a message on its way with a clock and a failed one with its two ways out', async () => {
  stubFetch({ 'POST /api/dm/ada': { status: 500, body: { ok: false, error: 'Сервер недоступен' } } });
  const { lobby } = await renderPhone([]);
  lobby.outboxFor(ada.id).items = [
    {
      localId: 'a',
      attachments: [],
      createdAt: 1_000,
      seen: new Set(),
      since: 0,
      state: 'sending',
      error: '',
      payload: { text: 'летит', attachmentIds: [], replyTo: undefined }
    },
    {
      localId: 'b',
      attachments: [],
      createdAt: 1_000,
      seen: new Set(),
      since: 0,
      state: 'failed',
      error: 'Ошибка',
      payload: { text: 'упало', attachmentIds: [], replyTo: undefined }
    }
  ];
  const list = await screen.findByRole('list', { name: 'Неотправленные сообщения' });
  expect(within(list).getByRole('img', { name: 'Отправляется' })).toBeTruthy();
  const failed = within(list).getByRole('alert');
  expect(within(failed).getByRole('button', { name: 'Повторить' })).toBeTruthy();
  expect(within(failed).getByRole('button', { name: 'Удалить' })).toBeTruthy();
});

test('a long press opens the menu as a sheet and deleting can be undone before anything is sent', async () => {
  const { calls } = stubFetch({ 'DELETE /api/dm/ada/messages/m1': { body: { ok: true, deleted: true } } });
  await renderPhone([message('m1', 'me', 'лишнее')]);

  await longPress(bubble('лишнее'));
  await userEvent.click(await screen.findByRole('menuitem', { name: 'Удалить' }));

  expect(screen.queryByText('лишнее')).toBeNull();
  const toast = defined(useToastsStore(pinia).items.at(-1), 'the undo toast');
  expect(toast.message).toBe('Сообщение удалено');
  expect(toast.duration).toBe(5000);
  defined(toast.actions?.[0], 'undo').onClick(toast.id);
  await nextTick();
  expect(screen.getByText('лишнее')).toBeTruthy();
  expect(calls.some((call) => call.method === 'DELETE')).toBe(false);
});

test.each([
  [
    'the five seconds are over',
    async () => {
      await vi.advanceTimersByTimeAsync(5000);
    }
  ],
  [
    'the page is hidden',
    async () => {
      window.dispatchEvent(new Event('pagehide'));
    }
  ],
  [
    'the session is about to end',
    async () => {
      useSessionStore(pinia).expectSessionEnd();
    }
  ]
])('a deletion is sent once %s', async (_name, happen) => {
  const { calls, fetchMock } = stubFetch({
    'DELETE /api/dm/ada/messages/m1': { body: { ok: true, deleted: true } }
  });
  await renderPhone([message('m1', 'me', 'лишнее')]);
  await longPress(bubble('лишнее'));
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const user = userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) });
  await user.click(await screen.findByRole('menuitem', { name: 'Удалить' }));
  expect(calls.some((call) => call.method === 'DELETE')).toBe(false);
  await happen();
  vi.useRealTimers();
  await vi.waitFor(() => expect(calls.map((call) => call.method)).toContain('DELETE'));
  // The page may be closing: the request has to outlive it.
  const init = fetchMock.mock.calls.map(([, options]) => options).find((options) => options?.method === 'DELETE');
  expect(init?.keepalive).toBe(true);
});

test('a deletion is sent when the chat closes, and a refused one brings the message back', async () => {
  const { calls } = stubFetch({
    'DELETE /api/dm/ada/messages/m1': { status: 500, body: { ok: false, error: 'Сервер недоступен' } }
  });
  const { view } = await renderPhone([message('m1', 'me', 'лишнее')]);
  await longPress(bubble('лишнее'));
  await userEvent.click(await screen.findByRole('menuitem', { name: 'Удалить' }));
  view.unmount();

  await vi.waitFor(() => expect(calls.map((call) => call.method)).toContain('DELETE'));
  await vi.waitFor(() => expect(useToastsStore(pinia).items.at(-1)?.variant).toBe('error'));
  await renderPhone([message('m1', 'me', 'лишнее')]);
  expect(screen.getByText('лишнее')).toBeTruthy();
});

test('a double tap toggles the heart', async () => {
  const { calls } = stubFetch({});
  await renderPhone([message('m1', 'ada', 'привет')]);
  const target = bubble('привет');
  tap(target);
  tap(target);
  await vi.waitFor(() =>
    expect(calls.some((call) => call.method === 'PUT' && call.url.includes('/api/reactions/dm/ada/m1'))).toBe(true)
  );
});

test('the unread messages start under their own line', async () => {
  await renderPhone([message('m1', 'ada', 'старое'), message('m2', 'ada', 'новое', { createdAt: 2_000 })], {
    prepare: (lobby) => {
      lobby.conversations = [
        {
          peer: { ...ada, badge: null },
          lastMessage: { preview: 'новое', kind: 'text', at: 2_000, fromMe: false },
          unreadCount: 1,
          isFriend: true,
          muted: false
        }
      ];
    }
  });
  const line = screen.getByText('Новые сообщения');
  expect(line.compareDocumentPosition(bubble('новое')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(line.compareDocumentPosition(bubble('старое')) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy();
});

test('without a network the chat says so and keeps the composer', async () => {
  const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
  await renderPhone([]);
  expect(screen.getByText('Нет сети, отправим позже')).toBeTruthy();
  expect(screen.getByText('ждём сеть…')).toBeTruthy();
  online.mockRestore();
  window.dispatchEvent(new Event('online'));
  await nextTick();
  expect(screen.queryByText('Нет сети, отправим позже')).toBeNull();
});

test('the header shows typing and opens the profile sheet with search and photos', async () => {
  stubFetch({
    'GET /api/dm/ada/media': {
      body: {
        ok: true,
        items: [
          {
            messageId: 'm9',
            createdAt: 1_000,
            attachment: {
              id: 'p1',
              context: 'dm',
              order: 0,
              kind: 'image',
              name: null,
              mimeType: 'image/jpeg',
              bytes: 10,
              width: 4,
              height: 3,
              state: 'ready',
              url: '/p1.jpg'
            }
          }
        ],
        nextCursor: null
      }
    }
  });
  const { lobby, view } = await renderPhone([]);
  lobby.dmTyping.note(ada.id, '', 'typing');
  await nextTick();
  expect(screen.getByText('печатает…')).toBeTruthy();
  const openDmAt = vi.spyOn(lobby, 'openDmAt').mockResolvedValue();

  await userEvent.click(screen.getByRole('button', { name: 'Профиль' }));
  const sheet = await screen.findByRole('dialog', { name: 'Профиль Ада' });
  await userEvent.click(await within(sheet).findByRole('button', { name: /Открыть сообщение с фото/ }));
  expect(openDmAt).toHaveBeenCalledWith(ada.id, 'm9');

  await userEvent.click(screen.getByRole('button', { name: 'Профиль' }));
  await userEvent.click(await screen.findByRole('button', { name: 'Найти' }));
  expect(view.emitted('search')).toEqual([[ada.id]]);
});

test('a photo opens full screen with its sender and a reply', async () => {
  await renderPhone([
    message('m1', 'ada', '', {
      attachments: [
        {
          id: 'p1',
          context: 'dm',
          order: 0,
          kind: 'image',
          name: null,
          mimeType: 'image/jpeg',
          bytes: 10,
          width: 4,
          height: 3,
          state: 'ready',
          url: '/p1.jpg'
        }
      ]
    })
  ]);
  await userEvent.click(screen.getByRole('button', { name: 'Открыть изображение 1 из 1' }));
  const viewer = await screen.findByRole('dialog', { name: 'Изображение 1 из 1' });
  expect(within(viewer).getByText('Ада')).toBeTruthy();
  await userEvent.click(within(viewer).getByRole('button', { name: 'Ответить на фото' }));
  expect(screen.queryByRole('dialog', { name: 'Изображение 1 из 1' })).toBeNull();
});

test('editing on a phone goes through the composer', async () => {
  const { calls } = stubFetch({
    'PATCH /api/dm/ada/messages/m1': {
      body: { ok: true, message: message('m1', 'me', 'исправлено', { editedAt: 2_000 }) }
    }
  });
  await renderPhone([message('m1', 'me', 'опечатка')]);
  await longPress(bubble('опечатка'));
  await userEvent.click(await screen.findByRole('menuitem', { name: 'Изменить' }));

  const field = await screen.findByRole('textbox', { name: /Сообщение|^$/ });
  await vi.waitFor(() => expect(field.textContent).toBe('опечатка'));
  await userEvent.click(field);
  await userEvent.keyboard('!');
  await userEvent.click(screen.getByRole('button', { name: /Сохранить|Отправить|Готово/ }));
  await vi.waitFor(() => expect(calls.map((call) => call.method)).toContain('PATCH'));
});

test('a chat opened at one message marks it and leads back to the newest', async () => {
  const scrolled = vi.fn();
  Element.prototype.scrollIntoView = scrolled;
  const { lobby } = await renderPhone([message('m1', 'ada', 'найденное')]);
  const latest = vi.spyOn(lobby.thread, 'showLatest').mockResolvedValue();
  lobby.thread.anchorMessageId = 'm1';
  lobby.thread.hasMoreAfter = true;

  await vi.waitFor(() => expect(scrolled).toHaveBeenCalled());
  expect(lobby.thread.anchorMessageId).toBeNull();
  await userEvent.click(screen.getByRole('button', { name: 'К последнему сообщению' }));
  expect(latest).toHaveBeenCalled();
  Reflect.deleteProperty(Element.prototype, 'scrollIntoView');
});

test('a chat that could not be loaded still has its way back', async () => {
  const { lobby } = await renderPhone([], { prepare: (store) => (store.thread.peer = null) });
  expect(lobby.thread.peer).toBeNull();
  expect(screen.getByRole('button', { name: 'Назад' })).toBeTruthy();
});
