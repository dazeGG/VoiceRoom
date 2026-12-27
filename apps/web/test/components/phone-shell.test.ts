// A portrait phone's lobby: the bottom bar in place of the sidebar, the chat rows, the search
// inside messages, and the way back from a room's own header.

import { screen, within } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { PORTRAIT_PHONE_QUERY } from '@voiceroom/call/engine/core/mobile-call-ui.store';
import type { ConversationSummary } from '@voiceroom/shared/contracts/messages';
import { afterEach, beforeAll, beforeEach, expect, test, vi } from 'vitest';
import { directMessageFromView } from '@/api/dm';
import LobbyPage from '@/features/home/LobbyPage.vue';
import { useLobbyStore } from '@/features/home/model/lobby.store';
import MobileCallTopbar from '@/features/room/components/MobileCallTopbar.vue';
import { ROOM_SHELL_KEY } from '@/features/room/shell';
import { useSessionStore } from '@/features/auth/session.store';
import { saveChatDraft } from '@/shared/chat/chat-drafts';
import { directMessage, publicUser } from '../fixtures/answers.ts';
import { installFakeWebSocket } from '../fixtures/fake-websocket.ts';
import { stubFetch } from '../fixtures/fetch.ts';
import { authUser } from '../fixtures/users.ts';
import { stubMatchMedia } from '../helpers/match-media.ts';
import { stubOverlayDom } from '../helpers/overlay-dom';
import { renderWithApp } from '../helpers/render.ts';
import { stubSplitterLayout } from '../helpers/splitter-layout';

stubOverlayDom();
stubSplitterLayout();

const user = authUser({ id: 'ada', login: 'ada', displayName: 'Ада' });
const bob = publicUser({ id: 'bob', login: 'bob', displayName: 'Боб' });
const clea = publicUser({ id: 'clea', login: 'clea', displayName: 'Клеа' });

function chat(
  peer: typeof bob,
  lastMessage: Partial<ConversationSummary['lastMessage']> = {},
  unreadCount = 0
): ConversationSummary {
  return {
    peer: { ...peer, badge: null },
    lastMessage: { at: Date.now(), kind: 'text', preview: 'Привет', fromMe: false, ...lastMessage },
    unreadCount,
    isFriend: true,
    muted: false
  };
}

// The phone screen is a chunk the lobby loads on demand; compiling it here keeps
// that one-off cost out of the wait for it to render.
beforeAll(async () => {
  await import('@/features/home/components/phone/PhoneHome.vue');
}, 30_000);

beforeEach(() => {
  installFakeWebSocket();
  stubMatchMedia([PORTRAIT_PHONE_QUERY]);
});
afterEach(() => {
  window.history.replaceState(null, '', '/app');
  localStorage.clear();
});

async function renderPhone() {
  const fetchStub = stubFetch({
    'GET /api/dm/conversations': {
      body: {
        ok: true,
        conversations: [chat(bob, {}, 2), chat(clea, { kind: 'attachment', preview: '', voice: true })]
      }
    },
    'GET /api/auth/rooms': { body: { ok: true, rooms: [] } },
    'GET /api/friends': {
      body: {
        ok: true,
        incomingRequestCount: 1,
        friends: [{ user: bob, online: true, friendsSince: 1, lastMessage: null, unreadCount: 2 }]
      }
    },
    'GET /api/friends/requests': {
      body: {
        ok: true,
        incoming: [{ id: 'r1', user: publicUser({ id: 'sveta', login: 'sveta' }), mutualFriends: 0, createdAt: 1 }],
        outgoing: []
      }
    },
    'GET /api/dm/search?q=%D0%BF%D0%B8%D1%80%D0%BE%D0%B3': {
      body: {
        ok: true,
        items: [
          { messageId: 'm7', peer: { ...bob, badge: null }, fromMe: false, snippet: 'Наш <b>пирог</b>', createdAt: 1 }
        ],
        nextCursor: null
      }
    },
    'GET /api/dm/bob/history?mode=around&limit=50&messageId=m7': {
      body: {
        ok: true,
        contractVersion: 1,
        mode: 'around',
        messages: [],
        pageInfo: { hasMoreBefore: false, hasMoreAfter: true }
      }
    }
  });
  saveChatDraft('ada', { type: 'dm', id: 'clea' }, { text: 'Уже иду' });
  const view = await renderWithApp(LobbyPage, {
    props: { user, loggingOut: false, onLogout: vi.fn(), onToast: vi.fn() }
  });
  useSessionStore(view.pinia).setUser(user);
  return { ...view, fetchStub, lobby: useLobbyStore(view.pinia) };
}

const bar = () => screen.getByRole('navigation', { name: 'Разделы' });
const tab = (name: RegExp) => within(bar()).getByRole('button', { name });

test('the bottom bar replaces the sidebar and switches the lists', async () => {
  const user = userEvent.setup();
  await renderPhone();

  expect(screen.queryByRole('button', { name: /боковую панель/ })).toBeNull();
  expect(await screen.findByRole('heading', { name: 'Чаты', level: 1 })).toBeTruthy();
  await vi.waitFor(() => expect(tab(/Чаты/).textContent).toContain('1'));
  expect(tab(/Друзья/).textContent).toContain('1');

  await user.click(tab(/Комнаты/));
  expect(screen.getByRole('heading', { name: 'Комнаты', level: 1 })).toBeTruthy();
  await user.click(tab(/Друзья/));
  expect(screen.getByRole('heading', { name: 'Друзья', level: 1 })).toBeTruthy();
  await user.click(tab(/Вы$/));
  expect(screen.getByRole('button', { name: /^Настройки/ })).toBeTruthy();
  expect(screen.getByRole('button', { name: /Написать разработчику/ })).toBeTruthy();
});

test('a chat row shows a voice message and this device’s draft; deleting asks first', async () => {
  const user = userEvent.setup();
  const { fetchStub } = await renderPhone();

  const row = await screen.findByRole('button', { name: 'Клеа' });
  expect(row.textContent).toContain('Черновик:');
  expect(row.textContent).toContain('Уже иду');

  // The swipe row's actions are inert until it opens, hence `hidden`.
  const [remove] = screen.getAllByRole('button', { name: 'Удалить', hidden: true });
  if (!remove) throw new Error('no delete action');
  await user.click(remove);
  expect(screen.getByRole('alertdialog', { name: 'Удалить переписку?' })).toBeTruthy();
  expect(fetchStub.calls.some((call) => call.method === 'DELETE')).toBe(false);
});

test('search marks the match as text and opens the conversation at that message', async () => {
  const user = userEvent.setup();
  const { lobby } = await renderPhone();
  const openDmAt = vi.spyOn(lobby, 'openDmAt');

  await user.click(await screen.findByRole('button', { name: 'Поиск' }));
  await user.type(screen.getByRole('searchbox', { name: 'Поиск' }), 'пирог');
  const messages = screen.getByRole('region', { name: 'Сообщения' });
  const found = await within(messages).findByRole('button', { name: /Боб/ });
  expect(found.textContent).toContain('Наш <b>пирог</b>');
  expect(found.querySelector('mark')?.textContent).toBe('пирог');
  expect(found.querySelector('b')).toBeNull();

  await user.click(found);
  expect(openDmAt).toHaveBeenCalledWith('bob', 'm7');
  await vi.waitFor(() => expect(lobby.thread.hasMoreAfter).toBe(true));
  // A live message would leave a gap under an old window, so it is held back.
  lobby.thread.append(directMessageFromView(directMessage({ id: 'new', senderId: 'bob', recipientId: 'ada' })));
  expect(lobby.thread.messages).toHaveLength(0);
  expect(screen.queryByRole('navigation', { name: 'Разделы' })).toBeNull();
});

test('a room header goes back to the lists only where the host offers it', async () => {
  const user = userEvent.setup();
  const back = vi.fn();
  await renderWithApp(MobileCallTopbar, {
    global: { provide: { [ROOM_SHELL_KEY]: { roomLeft: () => {}, roomsChanged: () => {}, back } } }
  });

  await user.click(screen.getByRole('button', { name: 'Назад' }));
  expect(back).toHaveBeenCalledOnce();
});
