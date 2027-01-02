// A phone's lobby: the bottom bar in place of the sidebar, the chat rows, the search
// inside messages, and the way back from a room's own header.

import { fireEvent, screen, within } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { nextTick, type ComponentPublicInstance } from 'vue';
import { PORTRAIT_PHONE_QUERY } from '@voiceroom/call/engine/core/mobile-call-ui.store';
import { isRecord } from '@voiceroom/shared/guards';
import type { ConversationSummary } from '@voiceroom/shared/contracts/messages';
import { afterEach, beforeAll, beforeEach, expect, test, vi } from 'vitest';
import { directMessageFromView } from '@/api/dm';
import LobbyPage from '@/features/home/LobbyPage.vue';
import { useLobbyStore } from '@/features/home/model/lobby.store';
import { markLobbyGreetingShown } from '@/features/home/model/new-year-greeting';
import MobileCallTopbar from '@/features/room/components/MobileCallTopbar.vue';
import { ROOM_SHELL_KEY } from '@/features/room/shell';
import { useSessionStore } from '@/features/auth/session.store';
import { SIDEWAYS_PHONE_QUERY } from '@/platform/phone-layout';
import { saveChatDraft } from '@/shared/chat/chat-drafts';
import { directMessage, publicUser } from '../fixtures/answers.ts';
import { installFakeWebSocket } from '../fixtures/fake-websocket.ts';
import { stubFetch, type Reply } from '../fixtures/fetch.ts';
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
  // On 1 January the New Year greeting would cover the lobby.
  markLobbyGreetingShown(user.id);
  installFakeWebSocket();
  stubMatchMedia([PORTRAIT_PHONE_QUERY]);
});
afterEach(() => {
  window.history.replaceState(null, '', '/app');
  localStorage.clear();
});

interface PhoneFriend {
  user: typeof bob;
  online: boolean;
}

interface PhoneOptions {
  conversations?: ConversationSummary[];
  /** Holds back the friends answer until it resolves. */
  friendsAfter?: Promise<void>;
  /** Replaces the default friend (Bob, online). An empty list is a real empty answer. */
  friends?: readonly PhoneFriend[];
  friendsStatus?: number;
  requestsStatus?: number;
  /** Called with the peer of every chat row that renders again. */
  onRowUpdate?: (peerId: string) => void;
}

function jsonReply(body: unknown, status?: number): Reply {
  if (status === undefined) return { body };
  return { status, body };
}

async function renderPhone({
  conversations = [chat(bob, {}, 2), chat(clea, { kind: 'attachment', preview: '', voice: true })],
  friendsAfter,
  friends,
  friendsStatus,
  requestsStatus,
  onRowUpdate
}: PhoneOptions = {}) {
  const fetchStub = stubFetch({
    'GET /api/dm/conversations': { body: { ok: true, conversations } },
    'GET /api/auth/rooms': { body: { ok: true, rooms: [] } },
    'GET /api/friends': jsonReply(
      {
        ok: true,
        incomingRequestCount: 1,
        friends: (friends ?? [{ user: bob, online: true }]).map((friend) => ({
          user: friend.user,
          online: friend.online,
          friendsSince: 1,
          lastMessage: null,
          unreadCount: 2
        }))
      },
      friendsStatus
    ),
    'GET /api/friends/requests': jsonReply(
      {
        ok: true,
        incoming: [{ id: 'r1', user: publicUser({ id: 'sveta', login: 'sveta' }), mutualFriends: 0, createdAt: 1 }],
        outgoing: []
      },
      requestsStatus
    ),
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
  if (friendsAfter) {
    const answer = fetchStub.fetchMock.getMockImplementation();
    fetchStub.fetchMock.mockImplementation(async (input, init) => {
      if (input === '/api/friends') await friendsAfter;
      if (!answer) throw new Error('the fetch stub has no answer');
      return answer(input, init);
    });
  }
  saveChatDraft('ada', { type: 'dm', id: 'clea' }, { text: 'Уже иду' });
  const view = await renderWithApp(LobbyPage, {
    props: { user, loggingOut: false, onLogout: vi.fn(), onToast: vi.fn() },
    global: {
      mixins: [
        {
          updated(this: ComponentPublicInstance) {
            const { conversation } = this.$.props;
            if (this.$.type.__name !== 'PhoneChatRow' || !isRecord(conversation) || !isRecord(conversation.peer))
              return;
            onRowUpdate?.(String(conversation.peer.id));
          }
        }
      ]
    }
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

/** A phone whose two layout queries the test turns; returns how to turn it. */
function turnablePhone() {
  const matching = new Set<string>([PORTRAIT_PHONE_QUERY]);
  const lists = new Map<string, EventTarget>();
  vi.stubGlobal('matchMedia', (media: string) => {
    const known = lists.get(media);
    if (known) return known;
    const list = Object.defineProperty(Object.assign(new EventTarget(), { media }), 'matches', {
      get: () => matching.has(media)
    });
    lists.set(media, list);
    return list;
  });
  return (to: 'upright' | 'sideways'): void => {
    matching.clear();
    matching.add(to === 'upright' ? PORTRAIT_PHONE_QUERY : SIDEWAYS_PHONE_QUERY);
    // One query reports before the other, as in a browser.
    for (const query of [PORTRAIT_PHONE_QUERY, SIDEWAYS_PHONE_QUERY]) {
      lists.get(query)?.dispatchEvent(Object.assign(new Event('change'), { matches: matching.has(query) }));
    }
  };
}

test('turning the phone sideways keeps the phone lobby and the open chat', async () => {
  const turn = turnablePhone();
  const user = userEvent.setup();
  await renderPhone();
  const rows = await screen.findByRole('list', { name: 'Чаты' });
  await user.click(await within(rows).findByRole('button', { name: 'Боб' }));
  const chat = await screen.findByRole('region', { name: 'Личные сообщения' });
  const back = within(chat).getByRole('button', { name: 'Назад' });

  turn('sideways');
  await nextTick();
  expect(screen.getByRole('region', { name: 'Личные сообщения' })).toBe(chat);
  expect(within(chat).getByRole('button', { name: 'Назад' })).toBe(back);
  expect(screen.queryByRole('button', { name: /боковую панель/ })).toBeNull();

  await user.click(back);
  expect(await screen.findByRole('navigation', { name: 'Разделы' })).toBeTruthy();
  turn('upright');
  await nextTick();
  expect(screen.getByRole('navigation', { name: 'Разделы' })).toBeTruthy();
});

test('a chat row shows a voice message and this device’s draft; deleting asks first', async () => {
  const user = userEvent.setup();
  const { fetchStub } = await renderPhone();

  const row = await screen.findByRole('button', { name: 'Клеа' });
  expect(row.textContent).toContain('Черновик:');
  expect(row.textContent).toContain('Уже иду');

  // The swipe row builds its actions when it is dragged open.
  expect(screen.queryByRole('button', { name: 'Удалить', hidden: true })).toBeNull();
  const touch = { pointerType: 'touch', isPrimary: true, pointerId: 1, clientY: 10 };
  await fireEvent.pointerDown(row, { ...touch, clientX: 300 });
  await fireEvent.pointerMove(row, { ...touch, clientX: 150 });
  await fireEvent.pointerUp(row, { ...touch, clientX: 150 });
  await user.click(screen.getByRole('button', { name: 'Удалить' }));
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

const many = (count: number) =>
  Array.from({ length: count }, (_, index) =>
    chat(publicUser({ id: `peer${index}`, login: `peer${index}`, displayName: `Чат ${index}` }))
  );

const chatRows = () => within(screen.getByRole('list', { name: 'Чаты' })).getAllByRole('listitem');

test('a long chat list shows a screenful first and the rest in steps', async () => {
  const sizes: number[] = [];
  const watcher = new MutationObserver(() => {
    const size = screen.queryByRole('list', { name: 'Чаты' })?.children.length;
    if (size && size !== sizes.at(-1)) sizes.push(size);
  });
  watcher.observe(document.body, { childList: true, subtree: true });
  const { lobby } = await renderPhone({ conversations: many(40) });
  await vi.waitFor(() => expect(chatRows()).toHaveLength(40));
  watcher.disconnect();
  expect(sizes[0]).toBe(12);
  expect(sizes.length).toBeGreaterThan(2);
  expect(lobby.conversations).toHaveLength(40);
});

test('a change to one chat re-renders that row alone', async () => {
  const updated: string[] = [];
  const { lobby } = await renderPhone({ conversations: many(3), onRowUpdate: (peerId) => updated.push(peerId) });
  await vi.waitFor(() => expect(chatRows()).toHaveLength(3));
  await vi.waitFor(() => expect(lobby.loaded).toBe(true));
  await nextTick();
  updated.length = 0;
  lobby.setManualUnread('peer1', true);
  await nextTick();
  expect(updated).toEqual(['peer1']);
});

test('the chats wait for the friends strip, so it does not push them down', async () => {
  const friends = Promise.withResolvers<void>();
  const { lobby } = await renderPhone({ friendsAfter: friends.promise });
  await vi.waitFor(() => expect(lobby.conversationsLoaded).toBe(true));
  expect(screen.queryByRole('list', { name: 'Чаты' })).toBeNull();
  friends.resolve();
  expect(await screen.findByRole('list', { name: 'Чаты' })).toBeTruthy();
  expect(screen.getByRole('navigation', { name: 'Друзья в сети' })).toBeTruthy();
});

test('a slow friends answer does not hold the chats back for long', async () => {
  await renderPhone({ friendsAfter: new Promise(() => {}) });
  expect(await screen.findByRole('list', { name: 'Чаты' })).toBeTruthy();
  expect(screen.queryByRole('navigation', { name: 'Друзья в сети' })).toBeNull();
});

test('friends that arrive after the chats are showing wait until the next visit', async () => {
  const user = userEvent.setup();
  const friends = Promise.withResolvers<void>();
  const { lobby } = await renderPhone({
    conversations: [chat({ ...bob, presenceStatus: 'online' }), chat({ ...clea, presenceStatus: 'online' })],
    friendsAfter: friends.promise
  });
  const list = await screen.findByRole('list', { name: 'Чаты' });
  friends.resolve();
  await vi.waitFor(() => expect(lobby.friendsSettled).toBe(true));
  await nextTick();
  expect(screen.queryByRole('navigation', { name: 'Друзья в сети' })).toBeNull();
  expect(within(list).getByRole('button', { name: 'Боб' }).querySelector('.ui-avatar__dot--online')).toBeTruthy();
  expect(within(list).getByRole('button', { name: 'Клеа' }).querySelector('.ui-avatar__dot--online')).toBeNull();

  await user.click(tab(/Друзья/));
  await user.click(tab(/Чаты/));
  expect(await screen.findByRole('navigation', { name: 'Друзья в сети' })).toBeTruthy();
  expect(screen.getByRole('list', { name: 'Чаты' })).toBeTruthy();
});

test('a failed requests answer does not reveal the chats before the friends answer', async () => {
  const user = userEvent.setup();
  const friends = Promise.withResolvers<void>();
  const { lobby } = await renderPhone({ friendsAfter: friends.promise, requestsStatus: 500 });
  await vi.waitFor(() => expect(lobby.conversationsLoaded).toBe(true));
  expect(lobby.loaded).toBe(false);
  expect(lobby.friendsSettled).toBe(false);
  expect(screen.queryByRole('list', { name: 'Чаты' })).toBeNull();

  friends.resolve();
  expect(await screen.findByRole('list', { name: 'Чаты' })).toBeTruthy();
  expect(screen.getByRole('navigation', { name: 'Друзья в сети' })).toBeTruthy();
  await user.click(tab(/Друзья/));
  expect(screen.queryByRole('button', { name: 'Принять' })).toBeNull();
  expect(screen.getByRole('button', { name: 'Боб' })).toBeTruthy();
});

test('no friends leaves the chats in place without a strip', async () => {
  const { lobby } = await renderPhone({ friends: [] });
  await vi.waitFor(() => expect(lobby.friendsSettled).toBe(true));
  expect(lobby.loaded).toBe(true);
  expect(lobby.friends).toEqual([]);
  expect(await screen.findByRole('list', { name: 'Чаты' })).toBeTruthy();
  expect(screen.queryByRole('navigation', { name: 'Друзья в сети' })).toBeNull();
});

test('a failed friends answer shows the chats without treating the list as loaded', async () => {
  const user = userEvent.setup();
  const { lobby } = await renderPhone({ friendsStatus: 500 });
  await vi.waitFor(() => expect(lobby.friendsSettled).toBe(true));
  expect(lobby.loaded).toBe(false);
  expect(await screen.findByRole('list', { name: 'Чаты' })).toBeTruthy();
  expect(screen.queryByRole('navigation', { name: 'Друзья в сети' })).toBeNull();
  await user.click(tab(/Друзья/));
  expect(screen.queryByText('Пока никого нет')).toBeNull();
  expect(screen.getByRole('button', { name: 'Принять' })).toBeTruthy();
});
