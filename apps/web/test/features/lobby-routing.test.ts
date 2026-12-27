// The lobby's address: a load on /r/:id goes back into that room's voice, ?dm=
// and mention links open what they point at and give the bare address back,
// the back button follows the address, and entering voice while a call runs
// elsewhere asks first.

import { createPinia, setActivePinia } from 'pinia';
import { createMemoryHistory, createRouter } from 'vue-router';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { useFriendCallStore } from '../../src/features/friend-call/friend-call.store.ts';
import { useLobbyRouting } from '../../src/features/home/model/use-lobby-routing.ts';
import { useRoomUiStore } from '../../src/features/room/room-ui.store.ts';
import type { LobbyStore } from '../../src/features/home/model/lobby.store.ts';
import { useRoomNavigationStore } from '../../src/features/home/model/room-navigation.store.ts';
import { ROOM_SWITCH_CONFIRM_STORAGE_KEY } from '../../src/features/home/model/room-switch-confirmation.ts';
import { useVoiceSessionStore } from '@voiceroom/call/engine/core/voice-session.store';
import { usePageStore } from '../../src/stores/page.store.ts';
import { spyOnPush, spyOnReplace } from '../helpers/router-spies.ts';

function makeRouter() {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/:pathMatch(.*)*', component: { render: () => null } }]
  });
  return { router, push: spyOnPush(router), replace: spyOnReplace(router) };
}

let roomNavigation: ReturnType<typeof useRoomNavigationStore>;
let voiceSession: ReturnType<typeof useVoiceSessionStore>;
let navigation: ReturnType<typeof makeRouter>;

function setup(path = '/app') {
  window.history.replaceState(null, '', path);
  const lobby: Pick<LobbyStore, 'mode' | 'openDm' | 'showHome' | 'view' | 'selectedFriendId'> = {
    mode: 'friends',
    view: 'home',
    selectedFriendId: null,
    openDm: vi.fn(async () => {}),
    showHome: vi.fn()
  };
  const rooms = { left: vi.fn<(roomId: string | null) => void>() };
  const routing = useLobbyRouting(lobby, rooms, navigation.router);
  return { lobby, rooms, routing };
}

let teardown = (): void => {};

beforeEach(() => {
  setActivePinia(createPinia());
  roomNavigation = useRoomNavigationStore();
  voiceSession = useVoiceSessionStore();
  navigation = makeRouter();
  // A browser with no desktop app to offer, so a room link joins right here.
  vi.spyOn(window.navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (X11; Linux x86_64)');
});

afterEach(() => {
  teardown();
  teardown = () => {};
  voiceSession.roomId = null;
  roomNavigation.clearEmbeddedRoom();
  roomNavigation.clearViewedRoom();
  localStorage.removeItem(ROOM_SWITCH_CONFIRM_STORAGE_KEY);
  window.history.replaceState(null, '', '/app');
  vi.restoreAllMocks();
});

test('a page opened on /r/:id goes back into that room and joins its voice', () => {
  const { lobby, routing } = setup('/r/abc123');
  teardown = routing.start();

  expect(lobby.mode).toBe('rooms');
  expect(roomNavigation.viewedRoomId).toBe('abc123');
  expect(roomNavigation.joinIntentRoomId).toBe('abc123');
  expect(roomNavigation.explicitJoin).toBe(false);
});

test('a ?dm= link opens that conversation and gives the bare address back', () => {
  const { lobby, routing } = setup('/app?dm=bob');
  teardown = routing.start();

  expect(lobby.openDm).toHaveBeenCalledWith('bob');
  expect(navigation.replace).toHaveBeenCalledWith('/app');
});

test('a mention link previews its room on that message without joining voice', () => {
  const { lobby, routing } = setup('/app?room=abc123&message=m1');
  teardown = routing.start();

  expect(lobby.mode).toBe('rooms');
  expect(roomNavigation.viewedRoomId).toBe('abc123');
  expect(roomNavigation.joinIntentRoomId).toBeNull();
  expect(roomNavigation.explicitJoin).toBe(false);
  expect(routing.previewAnchor.value).toEqual({ roomId: 'abc123', messageId: 'm1' });
  expect(navigation.replace).toHaveBeenCalledWith('/app');
});

test('the back button shows the room in the address, until the routing stops', () => {
  const { lobby, routing } = setup('/app');
  const stop = routing.start();

  window.history.replaceState(null, '', '/r/xyz789');
  window.dispatchEvent(new PopStateEvent('popstate'));
  expect(lobby.mode).toBe('rooms');
  expect(roomNavigation.viewedRoomId).toBe('xyz789');

  stop();
  window.history.replaceState(null, '', '/r/other1');
  window.dispatchEvent(new PopStateEvent('popstate'));
  expect(roomNavigation.viewedRoomId).toBe('xyz789');
});

test('entering a room with no call running goes straight in and puts the room in the address', () => {
  const { lobby, routing } = setup('/app');

  routing.requestEnterRoom('abc123');

  expect(routing.pendingRoomSwitchId.value).toBe('');
  expect(lobby.mode).toBe('rooms');
  expect(roomNavigation.joinIntentRoomId).toBe('abc123');
  expect(roomNavigation.explicitJoin).toBe(true);
  expect(navigation.push).toHaveBeenCalledWith('/r/abc123');
});

test('creating a room can enter voice without an explicit join intent', () => {
  const { routing } = setup('/app');
  routing.requestEnterRoom('created-room', 'created');
  expect(roomNavigation.joinIntentRoomId).toBe('created-room');
  expect(roomNavigation.explicitJoin).toBe(false);
});

test('entering another room during a call asks first; cancelling stays, confirming switches', () => {
  const { routing } = setup('/app');
  voiceSession.roomId = 'live01';

  routing.requestEnterRoom('abc123');
  expect(routing.pendingRoomSwitchId.value).toBe('abc123');
  expect(navigation.push).not.toHaveBeenCalled();

  routing.resolveRoomSwitch(false);
  expect(routing.pendingRoomSwitchId.value).toBe('');
  expect(navigation.push).not.toHaveBeenCalled();

  routing.requestEnterRoom('abc123');
  routing.resolveRoomSwitch(true);
  expect(roomNavigation.joinIntentRoomId).toBe('abc123');
  expect(navigation.push).toHaveBeenCalledWith('/r/abc123');
});

test('going home closes the room on screen and shows the call room in the address', () => {
  const { lobby, routing } = setup('/app');
  voiceSession.roomId = 'live01';
  routing.previewRoom('abc123');
  expect(roomNavigation.viewedRoomId).toBe('abc123');

  routing.goHome();

  expect(lobby.showHome).toHaveBeenCalled();
  expect(roomNavigation.viewedRoomId).toBeNull();
  expect(navigation.replace).toHaveBeenLastCalledWith('/r/live01');
});

test('a room left from its own button is dropped from the lobby and from the screen', () => {
  const { rooms, routing } = setup('/r/abc123');
  teardown = routing.start();

  routing.closeLeftRoom('abc123');

  expect(rooms.left).toHaveBeenCalledWith('abc123');
  expect(roomNavigation.viewedRoomId).toBeNull();
  expect(roomNavigation.embeddedRoomId).toBeNull();
  expect(usePageStore().screen).toBe('start');
  expect(navigation.replace).toHaveBeenCalledWith('/app');
});

const callId = '5acc9260-4005-4551-84ef-006e7d7f848b';

test('a notification mention keeps the embedded call and does not join the other room', async () => {
  const { routing } = setup('/app');
  voiceSession.roomId = 'abc123';
  roomNavigation.selectRoomForVoiceEntry('abc123', false);
  await routing.openNotificationTarget({ kind: 'room-message', roomId: 'other1', messageId: 'm1' });

  expect(roomNavigation.embeddedRoomId).toBe('abc123');
  expect(roomNavigation.viewedRoomId).toBe('other1');
  expect(roomNavigation.joinIntentRoomId).toBeNull();
  expect(roomNavigation.explicitJoin).toBe(false);
  expect(routing.previewAnchor.value).toEqual({ roomId: 'other1', messageId: 'm1' });
});

test('a mention of the room already in the call opens its chat', async () => {
  const { routing } = setup('/app');
  voiceSession.roomId = 'abc123';
  roomNavigation.selectRoomForVoiceEntry('abc123', true);
  const roomUi = useRoomUiStore();
  await routing.openNotificationTarget({ kind: 'room-message', roomId: 'abc123', messageId: 'm1' });

  expect(roomUi.chatOpen).toBe(true);
  expect(roomNavigation.embeddedRoomId).toBe('abc123');
  expect(roomNavigation.joinIntentRoomId).toBeNull();
});

test('a notification opens a DM during a friend call without leaving the call', async () => {
  const { lobby, routing } = setup('/app');
  const calls = useFriendCallStore();
  const leave = vi.spyOn(calls, 'leave');
  calls.voice = {
    callId,
    roomId: 'friend-room',
    peerId: 'ada',
    seatToken: '6acc9260-4005-4551-84ef-006e7d7f848b'
  };
  await routing.openNotificationTarget({ kind: 'dm', peerId: 'bob' });

  expect(lobby.openDm).toHaveBeenCalledWith('bob');
  expect(leave).not.toHaveBeenCalled();
  expect(calls.voice?.roomId).toBe('friend-room');
});

test('a home notification during a call stays there', async () => {
  const { lobby, routing } = setup('/app');
  voiceSession.roomId = 'abc123';
  roomNavigation.selectRoomForVoiceEntry('abc123', true);
  await routing.openNotificationTarget({ kind: 'home' });

  expect(lobby.showHome).not.toHaveBeenCalled();
  expect(roomNavigation.embeddedRoomId).toBe('abc123');
});

test('a private-call notification opens that DM and does not enter a room', async () => {
  const { lobby, routing } = setup('/app');
  const realFetch = globalThis.fetch;
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => Response.json({ ok: true, peerUserId: 'ada' }))
  );
  try {
    await routing.openNotificationTarget({ kind: 'private-call', callId });
    expect(lobby.openDm).toHaveBeenCalledWith('ada');
    expect(roomNavigation.joinIntentRoomId).toBeNull();
    expect(roomNavigation.embeddedRoomId).toBeNull();
  } finally {
    vi.stubGlobal('fetch', realFetch);
  }
});

test('a room invitation with no call enters the way the invite button does', async () => {
  const { lobby, routing } = setup('/app');
  await routing.openNotificationTarget({ kind: 'room', roomId: 'abc123' });

  expect(routing.pendingRoomSwitchId.value).toBe('');
  expect(lobby.mode).toBe('rooms');
  expect(roomNavigation.joinIntentRoomId).toBe('abc123');
  expect(roomNavigation.explicitJoin).toBe(true);
  expect(roomNavigation.embeddedRoomId).toBe('abc123');
  expect(navigation.push).toHaveBeenCalledWith('/r/abc123');
});

test('a room invitation to the room already on screen only shows it', async () => {
  const { lobby, routing } = setup('/app');
  voiceSession.roomId = 'abc123';
  roomNavigation.selectRoomForVoiceEntry('abc123', false);
  roomNavigation.joinIntentRoomId = null;
  lobby.mode = 'rooms';
  const calls = useFriendCallStore();
  const leave = vi.spyOn(calls, 'leave');

  await routing.openNotificationTarget({ kind: 'room', roomId: 'abc123' });

  expect(routing.pendingRoomSwitchId.value).toBe('');
  expect(roomNavigation.joinIntentRoomId).toBeNull();
  expect(roomNavigation.embeddedRoomId).toBe('abc123');
  expect(roomNavigation.viewedRoomId).toBe('abc123');
  expect(voiceSession.roomId).toBe('abc123');
  expect(leave).not.toHaveBeenCalled();
  expect(navigation.push).not.toHaveBeenCalled();
});

test('a room invitation during another call asks before switching', async () => {
  const { routing } = setup('/app');
  voiceSession.roomId = 'live01';
  roomNavigation.selectRoomForVoiceEntry('live01', true);
  const calls = useFriendCallStore();
  const leave = vi.spyOn(calls, 'leave');

  await routing.openNotificationTarget({ kind: 'room', roomId: 'abc123' });

  expect(routing.pendingRoomSwitchId.value).toBe('abc123');
  expect(navigation.push).not.toHaveBeenCalled();
  expect(leave).not.toHaveBeenCalled();
  expect(voiceSession.roomId).toBe('live01');
  expect(roomNavigation.embeddedRoomId).toBe('live01');
  expect(roomNavigation.joinIntentRoomId).toBe('live01');
});

test('a room invitation during a friend call asks and does not leave the call', async () => {
  const { routing } = setup('/app');
  const calls = useFriendCallStore();
  const leave = vi.spyOn(calls, 'leave');
  calls.voice = {
    callId,
    roomId: 'friend-room',
    peerId: 'ada',
    seatToken: '6acc9260-4005-4551-84ef-006e7d7f848b'
  };
  voiceSession.roomId = 'friend-room';

  await routing.openNotificationTarget({ kind: 'room', roomId: 'abc123' });

  expect(routing.pendingRoomSwitchId.value).toBe('abc123');
  expect(leave).not.toHaveBeenCalled();
  expect(calls.voice?.roomId).toBe('friend-room');
  expect(navigation.push).not.toHaveBeenCalled();
});

test('a private-call notification with no peer goes home and does not join', async () => {
  const { lobby, routing } = setup('/app');
  const realFetch = globalThis.fetch;
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => Promise.reject(new Error('offline')))
  );
  try {
    await routing.openNotificationTarget({ kind: 'private-call', callId });
    expect(lobby.showHome).toHaveBeenCalled();
    expect(lobby.openDm).not.toHaveBeenCalled();
    expect(roomNavigation.joinIntentRoomId).toBeNull();
  } finally {
    vi.stubGlobal('fetch', realFetch);
  }
});
