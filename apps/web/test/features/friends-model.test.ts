// The lobby's friends model: loading, live presence and relationships.

import { afterEach, expect, test, vi } from 'vitest';
import { friend, incomingRequest, outgoingRequest, publicUser } from '../fixtures/answers.ts';
import { stubFetch, type Reply } from '../fixtures/fetch.ts';
import { notificationPreferences } from '../fixtures/users.ts';
import { freshImport } from '../helpers/fresh-module.ts';

type Handler = (event: { type: string; payload: Record<string, unknown> }) => void;
let emit: Handler = () => {};
vi.mock('../../src/api/realtime', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getAppRealtime: () => ({
    subscribe: (onEvent: Handler) => {
      emit = onEvent;
      return vi.fn();
    }
  })
}));

vi.mock('@voiceroom/call/engine/media/cues', () => ({
  playDirectMessageCue: vi.fn(),
  playFriendAcceptedCue: vi.fn(),
  playFriendRequestCue: vi.fn(),
  playRingCue: vi.fn()
}));

const user = (id: string, login = id) => publicUser({ id, login, displayName: login });

let stop: (() => void) | null = null;
afterEach(() => {
  stop?.();
  stop = null;
});

const friendList = {
  body: {
    ok: true,
    friends: [friend({ user: user('anna'), online: true }), friend({ user: user('boris'), online: false })],
    incomingRequestCount: 1
  }
};

async function startLobby(friends: Reply = friendList) {
  stubFetch({
    '/api/friends': friends,
    '/api/friends/requests': {
      body: {
        ok: true,
        incoming: [incomingRequest({ user: user('vera') })],
        outgoing: [outgoingRequest({ user: user('gleb') })]
      }
    },
    '/api/notifications/preferences': { body: { ok: true, preferences: notificationPreferences() } }
  });
  const { useLobbyStore } = await freshImport(() => import('../../src/features/home/model/lobby.store.ts'));
  const lobby = useLobbyStore();
  stop = lobby.init('me');
  await vi.waitFor(() => expect(lobby.loaded).toBe(true));
  return lobby;
}

const onlineOf = (lobby: Awaited<ReturnType<typeof startLobby>>, id: string) =>
  lobby.friends.find((friend) => friend.user.id === id)?.online;

test('the lobby loads friends and requests and knows each relationship', async () => {
  const lobby = await startLobby();
  expect(lobby.friends.map((friend) => friend.user.id)).toEqual(['anna', 'boris']);
  expect(lobby.incomingRequestCount).toBe(1);
  await vi.waitFor(() => expect(lobby.getFriendRelationship('vera')).toBe('incoming'));
  expect(lobby.getFriendRelationship('anna')).toBe('friend');
  expect(lobby.getFriendRelationship('gleb')).toBe('outgoing');
  expect(lobby.getFriendRelationship('stranger')).toBe('none');
});

test('the realtime snapshot decides who is online, and presence events update it', async () => {
  const lobby = await startLobby();
  emit({ type: 'ready', payload: { onlineFriendIds: ['boris'] } });
  expect(onlineOf(lobby, 'anna')).toBe(false);
  expect(onlineOf(lobby, 'boris')).toBe(true);

  emit({ type: 'friend.presence', payload: { userId: 'anna', online: true } });
  expect(onlineOf(lobby, 'anna')).toBe(true);
});

test('a friend list refreshed after the snapshot keeps live presence for known friends', async () => {
  const lobby = await startLobby();
  emit({ type: 'ready', payload: { onlineFriendIds: ['boris'] } });
  await lobby.refreshFriends();
  // The HTTP result says anna online, boris offline; the live snapshot wins.
  expect(onlineOf(lobby, 'anna')).toBe(false);
  expect(onlineOf(lobby, 'boris')).toBe(true);
});

test('a new friend request and an accepted request each play their sound', async () => {
  await startLobby();
  const cues = await import('@voiceroom/call/engine/media/cues');
  emit({ type: 'friend.request', payload: { request: { user: user('dima') } } });
  expect(cues.playFriendRequestCue).toHaveBeenCalledTimes(1);
  emit({ type: 'friend.accepted', payload: { friend: { user: user('dima'), online: true } } });
  expect(cues.playFriendAcceptedCue).toHaveBeenCalledTimes(1);
});

test('a reconnect picks up direct messages that arrived while the socket was down', async () => {
  let unread = 0;
  const lobby = await startLobby(() => ({
    body: {
      ok: true,
      friends: [friend({ user: user('anna'), online: true, unreadCount: unread })],
      incomingRequestCount: 0
    }
  }));
  emit({ type: 'ready', payload: { onlineFriendIds: ['anna'] } });
  // anna writes in the gap between the old socket dying and the new one opening,
  // so no dm.message ever reaches this client; only the next snapshot can tell.
  unread = 2;
  emit({ type: 'ready', payload: { onlineFriendIds: ['anna'] } });
  await vi.waitFor(() => expect(lobby.friends[0]?.unreadCount).toBe(2));
});

test('signing out clears what the lobby held, so the next account sees none of it', async () => {
  const lobby = await startLobby();
  await vi.waitFor(() => expect(lobby.requests.incoming).toHaveLength(1));
  lobby.setMode('rooms');
  lobby.showPeople();
  lobby.selectedFriendId = 'anna';
  const queued = lobby.outboxFor('anna');

  stop?.();
  stop = null;

  expect(lobby).toMatchObject({
    friends: [],
    incomingRequestCount: 0,
    requests: { incoming: [], outgoing: [] },
    loaded: false,
    friendsSettled: false,
    mode: 'friends',
    view: 'home',
    selectedFriendId: null
  });
  expect(lobby.outboxFor('anna')).not.toBe(queued);
});

test('an answer for the signed-out account does not fill the next one', async () => {
  const lobby = await startLobby();
  const release = holdRequest('/api/friends');
  const refreshing = lobby.refreshFriends();
  stop?.();
  stop = null;
  expect(lobby.friends).toEqual([]);
  expect(lobby.friendsSettled).toBe(false);
  release();
  await refreshing;
  expect(lobby.friends).toEqual([]);
  expect(lobby.loaded).toBe(false);
  expect(lobby.friendsSettled).toBe(false);
});

// Holds the next request to `path` until released; every other request passes through.
function holdRequest(path: string) {
  const passThrough = globalThis.fetch;
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : input instanceof URL ? input.href : input;
    if (url === path) await held;
    return passThrough(input, init);
  });
  return release;
}

const unreadAnna = {
  body: {
    ok: true,
    friends: [
      friend({
        user: user('anna'),
        unreadCount: 3,
        lastMessage: { id: 'm1', body: 'Секрет', createdAt: 1, fromMe: false }
      }),
      friend({ user: user('boris'), unreadCount: 1 })
    ],
    incomingRequestCount: 0
  }
};

test('a friends snapshot built before a conversation deletion does not restore its badge', async () => {
  const lobby = await startLobby(unreadAnna);
  expect(lobby.friends.find((entry) => entry.user.id === 'anna')?.unreadCount).toBe(3);

  const release = holdRequest('/api/friends');
  const refreshing = lobby.refreshFriends();
  emit({ type: 'dm.conversation.deleted', payload: { peerId: 'anna' } });
  release();
  await refreshing;

  const anna = lobby.friends.find((entry) => entry.user.id === 'anna');
  expect(anna?.unreadCount).toBe(0);
  expect(anna?.lastMessage).toBeNull();
  expect(lobby.friends.find((entry) => entry.user.id === 'boris')?.unreadCount).toBe(1);
});

test('the deleting tab keeps a conversation reopened after the realtime event beat its answer', async () => {
  const lobby = await startLobby(unreadAnna);
  stubFetch({ 'DELETE /api/dm/anna': { status: 204 } });
  const release = holdRequest('/api/dm/anna');
  const deleting = lobby.deleteConversation('anna');
  emit({ type: 'dm.conversation.deleted', payload: { peerId: 'anna' } });
  expect(lobby.friends.find((entry) => entry.user.id === 'anna')?.unreadCount).toBe(0);

  // Reopened and written to before the DELETE answer arrives.
  lobby.view = 'dm';
  lobby.selectedFriendId = 'anna';
  const outbox = lobby.outboxFor('anna');
  release();
  await deleting;

  expect(lobby.view).toBe('dm');
  expect(lobby.selectedFriendId).toBe('anna');
  expect(lobby.outboxFor('anna')).toBe(outbox);
});
