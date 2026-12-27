// The lobby's address on a real browser history: the router writes entries
// after its guards, so the address the lobby reads may lag behind the route.
// The back button inside the lobby ends on the room the call is in, as
// SvelteKit's synchronous replaceState did, and a back button out of the lobby
// is left alone.

import { render } from '@testing-library/vue';
import { defineComponent, h, reactive } from 'vue';
import { createPinia, setActivePinia } from 'pinia';
import { createRouter, createWebHistory, type Router } from 'vue-router';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { followPhoneHistory, usePhoneScreenHistory } from '@/features/home/model/use-phone-history';
import { useLobbyRouting } from '../../src/features/home/model/use-lobby-routing.ts';
import type { LobbyStore } from '../../src/features/home/model/lobby.store.ts';
import { useRoomNavigationStore } from '../../src/features/home/model/room-navigation.store.ts';
import { ROOM_SWITCH_CONFIRM_STORAGE_KEY } from '../../src/features/home/model/room-switch-confirmation.ts';
import { useVoiceSessionStore } from '@voiceroom/call/engine/core/voice-session.store';
import { isShallowEntry, shallowPush } from '../../src/shared/utils/shallow-routing.ts';

let router: Router;
let voiceSession: ReturnType<typeof useVoiceSessionStore>;
let stop = (): void => {};

function openAt(...paths: string[]) {
  return openLobby(paths, false);
}

async function openLobby(paths: string[], phone: boolean) {
  window.history.replaceState(null, '', '/app');
  router = createRouter({
    history: createWebHistory(),
    routes: [{ path: '/:pathMatch(.*)*', component: { render: () => null } }]
  });
  for (const path of paths) await router.push(path);
  await router.isReady();
  const lobby: Pick<LobbyStore, 'mode' | 'openDm' | 'showHome' | 'view' | 'selectedFriendId'> = reactive({
    mode: 'friends',
    view: 'home',
    selectedFriendId: null,
    openDm: vi.fn(async (peerId: string) => {
      lobby.selectedFriendId = peerId;
      lobby.view = 'dm';
    }),
    showHome: vi.fn(() => {
      lobby.view = 'home';
    })
  });
  const routing = useLobbyRouting(lobby, { left: vi.fn() }, router, () => phone);
  stop = routing.start();
  return { ...routing, lobby };
}

/** The address and the route both settle on `path`. */
async function settlesOn(path: string): Promise<void> {
  await vi.waitFor(() => {
    expect(window.location.pathname).toBe(path);
    expect(router.currentRoute.value.path).toBe(path);
  });
  // Nothing still running moves it afterwards.
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(window.location.pathname).toBe(path);
  expect(router.currentRoute.value.path).toBe(path);
}

function back(): Promise<void> {
  return new Promise((resolve) => {
    window.addEventListener('popstate', () => resolve(), { once: true });
    window.history.back();
  });
}

beforeEach(() => {
  setActivePinia(createPinia());
  voiceSession = useVoiceSessionStore();
  vi.spyOn(window.navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (X11; Linux x86_64)');
});

afterEach(() => {
  stop();
  stop = () => {};
  voiceSession.roomId = null;
  localStorage.removeItem(ROOM_SWITCH_CONFIRM_STORAGE_KEY);
  window.history.replaceState(null, '', '/app');
  vi.restoreAllMocks();
});

test('the back button home during a call keeps the call room in the address', async () => {
  const routing = await openAt('/app');
  routing.requestEnterRoom('abc123');
  await settlesOn('/r/abc123');
  voiceSession.roomId = 'abc123';

  await back();

  await settlesOn('/r/abc123');
  expect(isShallowEntry('/r/abc123')).toBe(true);
});

test('the back button to the previous room after a switch keeps the room the call moved to', async () => {
  const routing = await openAt('/app');
  routing.requestEnterRoom('abc123');
  await settlesOn('/r/abc123');
  voiceSession.roomId = 'abc123';
  routing.requestEnterRoom('xyz789');
  routing.resolveRoomSwitch(true);
  await settlesOn('/r/xyz789');
  voiceSession.roomId = 'xyz789';

  await back();

  await settlesOn('/r/xyz789');
  expect(useRoomNavigationStore().viewedRoomId).toBe('abc123');
});

test('the back button out of the lobby goes to that page', async () => {
  await openAt('/login', '/app');

  await back();

  await settlesOn('/login');
});

test('entering a room puts it in the address before the room mounts', async () => {
  const routing = await openAt('/app');
  routing.requestEnterRoom('abc123');
  // The room client and the room chat read their room from the address.
  expect(window.location.pathname).toBe('/r/abc123');
  await settlesOn('/r/abc123');
});

test('browsing away from a linked conversation keeps Back pointed at that DM', async () => {
  const routing = await openAt('/app');
  await shallowPush(router, '/app?dm=call-peer');
  routing.browseFromLinkedDm('another-friend');
  await vi.waitFor(() => expect(router.currentRoute.value.query).toEqual({ dm: 'another-friend' }));
  expect(window.location.pathname).toBe('/app');

  await back();
  await vi.waitFor(() => expect(router.currentRoute.value.query).toEqual({ dm: 'call-peer' }));
  expect(window.location.pathname).toBe('/app');
});

test('a notification link keeps its DM open after removing the initial handoff query', async () => {
  const { lobby } = await openAt('/app?dm=call-peer');
  await vi.waitFor(() => {
    expect(router.currentRoute.value.fullPath).toBe('/app');
    expect(lobby.view).toBe('dm');
    expect(lobby.selectedFriendId).toBe('call-peer');
  });
});

test('the phone can return from a mention and Forward opens its original room message', async () => {
  const routing = await openLobby(['/app'], true);
  const stopPhone = followPhoneHistory(
    {
      screen: () => {
        const anchor = routing.previewAnchor.value;
        return anchor ? ['mention', anchor.roomId, anchor.messageId].join(':') : null;
      },
      close: routing.goHome
    },
    router
  );
  const mention = '/app?room=abc123&message=mention-id';
  try {
    routing.openRoomMessage('abc123', 'mention-id');
    await vi.waitFor(() => expect(router.currentRoute.value.fullPath).toBe(mention));

    routing.goHome();
    await vi.waitFor(() => expect(router.currentRoute.value.fullPath).toBe('/app'));
    expect(routing.previewAnchor.value).toBeNull();

    window.history.forward();
    await vi.waitFor(() => expect(routing.previewAnchor.value).toEqual({ roomId: 'abc123', messageId: 'mention-id' }));
    expect(router.currentRoute.value.fullPath).toBe(mention);
  } finally {
    stopPhone();
  }
});

function mountStack(appRouter: Router) {
  const result: { stack?: ReturnType<typeof usePhoneScreenHistory> } = {};
  const page = render(
    defineComponent({
      setup() {
        result.stack = usePhoneScreenHistory(
          appRouter,
          () => true,
          () => {}
        );
        return () => h('div');
      }
    })
  );
  if (!result.stack) throw new Error('missing phone stack');
  return { ...result.stack, unmount: () => page.unmount() };
}

test('a phone notification DM is one Back from the list', async () => {
  const routing = await openLobby(['/app'], true);
  const stopPhone = followPhoneHistory(
    {
      screen: () =>
        routing.lobby.view === 'dm' && routing.lobby.selectedFriendId ? `dm:${routing.lobby.selectedFriendId}` : null,
      close: () => {
        routing.lobby.view = 'home';
        routing.lobby.selectedFriendId = null;
      }
    },
    router
  );
  try {
    await routing.openNotificationTarget({ kind: 'dm', peerId: 'ada' });
    await vi.waitFor(() => expect(router.currentRoute.value.fullPath).toBe('/app?dm=ada'));
    window.history.back();
    await vi.waitFor(() => expect(routing.lobby.view).toBe('home'));
    expect(router.currentRoute.value.fullPath).toBe('/app');
  } finally {
    stopPhone();
  }
});

test('a room invitation on the phone leaves the screens, opens the room, and Back returns', async () => {
  const routing = await openLobby(['/app'], true);
  const stack = mountStack(router);
  try {
    stack.openScreen('settings');
    await vi.waitFor(() => expect(stack.screens.value).toEqual(['settings']));
    stack.leaveScreens(() => {
      void routing.openNotificationTarget({ kind: 'room', roomId: 'abc123' });
    });
    await vi.waitFor(() => expect(stack.screens.value).toEqual([]));
    await settlesOn('/r/abc123');
    expect(useRoomNavigationStore().joinIntentRoomId).toBe('abc123');
    await back();
    await settlesOn('/app');
  } finally {
    stack.unmount();
  }
});

test('a notification mention leaves the phone screens first, and Back returns to the list', async () => {
  const routing = await openLobby(['/app'], true);
  const stopPhone = followPhoneHistory(
    {
      screen: () => {
        const anchor = routing.previewAnchor.value;
        return anchor ? ['mention', anchor.roomId, anchor.messageId].join(':') : null;
      },
      close: routing.goHome
    },
    router
  );
  const stack = mountStack(router);
  try {
    stack.openScreen('mentions');
    await vi.waitFor(() => expect(stack.screens.value).toEqual(['mentions']));
    stack.leaveScreens(() => {
      void routing.openNotificationTarget({ kind: 'room-message', roomId: 'abc123', messageId: 'm1' });
    });
    await vi.waitFor(() => {
      expect(stack.screens.value).toEqual([]);
      expect(routing.previewAnchor.value).toEqual({ roomId: 'abc123', messageId: 'm1' });
    });
    await vi.waitFor(() => expect(router.currentRoute.value.fullPath).toBe('/app?room=abc123&message=m1'));
    window.history.back();
    await vi.waitFor(() => expect(router.currentRoute.value.fullPath).toBe('/app'));
    expect(routing.previewAnchor.value).toBeNull();
  } finally {
    stack.unmount();
    stopPhone();
  }
});
