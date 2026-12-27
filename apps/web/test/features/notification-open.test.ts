// The page accepts a notification target before it routes, holds that target
// until the lobby can open it, and does not leave a standalone call to do so.

import { nextTick } from 'vue';
import { createMemoryHistory, createRouter, type Router } from 'vue-router';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import {
  NOTIFICATION_ACCEPTED,
  NOTIFICATION_OPEN,
  NOTIFICATION_PROBE,
  NOTIFICATION_PROBE_REPLY
} from '@voiceroom/shared/notification-target';
import type { useSessionStore } from '../../src/features/auth/session.store.ts';
import { loadFailedPagesInFull } from '../../src/router.ts';
import type { useCallActivityStore } from '../../src/shared/call-activity.store.ts';
import type * as NotificationOpenModule from '../../src/shared/notifications/notification-open.ts';
import { authUser } from '../fixtures/users.ts';
import { freshImport } from '../helpers/fresh-module.ts';

type OpenApi = typeof NotificationOpenModule;
type Session = ReturnType<typeof useSessionStore>;
type Calls = ReturnType<typeof useCallActivityStore>;

const CALL = '5acc9260-4005-4551-84ef-006e7d7f848b';
let api: OpenApi;
let session: Session;
let calls: Calls;
const offered = vi.fn<(open: () => void) => void>();
let router: Router;

function send(data: unknown, origin = window.location.origin): Promise<unknown> {
  const channel = new MessageChannel();
  const reply = new Promise<unknown>((resolve) => {
    channel.port1.onmessage = (event: MessageEvent<unknown>) => resolve(event.data);
  });
  navigator.serviceWorker.dispatchEvent(new MessageEvent('message', { data, origin, ports: [channel.port2] }));
  return reply;
}

function openMessage(target: unknown, requestId = 'open-1'): unknown {
  return { type: NOTIFICATION_OPEN, requestId, target };
}

function failingRouter(): Router {
  return createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', component: { render: () => null } },
      {
        path: '/privacy',
        component: () => Promise.reject(new TypeError('Failed to fetch dynamically imported module'))
      }
    ]
  });
}

beforeEach(async () => {
  const container = new EventTarget();
  Object.defineProperty(navigator, 'serviceWorker', {
    configurable: true,
    value: Object.assign(container, { controller: null })
  });
  api = await freshImport(() => import('../../src/shared/notifications/notification-open.ts'));
  const sessions = await import('../../src/features/auth/session.store.ts');
  const activity = await import('../../src/shared/call-activity.store.ts');
  session = sessions.useSessionStore();
  calls = activity.useCallActivityStore();
  offered.mockClear();
  router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/:pathMatch(.*)*', component: { render: () => null } }]
  });
  api.installNotificationOpenListener(router, offered);
  api.watchNotificationAccount();
});

afterEach(() => {
  vi.useRealTimers();
  Reflect.deleteProperty(navigator, 'serviceWorker');
});

test('the page answers a probe with no service-worker controller and ignores a foreign message', async () => {
  expect(navigator.serviceWorker.controller).toBeNull();
  const reply = await send({ type: NOTIFICATION_PROBE, requestId: 'probe-1', target: { kind: 'dm', peerId: 'ada' } });
  expect(reply).toEqual({
    type: NOTIFICATION_PROBE_REPLY,
    requestId: 'probe-1',
    inCall: false,
    canOpenWithoutLeaving: true
  });

  const opened = vi.fn();
  void send(
    { type: NOTIFICATION_OPEN, requestId: 'foreign', target: { kind: 'dm', peerId: 'ada' } },
    'https://evil.example'
  );
  void send(openMessage({ kind: 'dm', peerId: '../ada' }, 'bad'));
  session.setUser(authUser({ id: 'ada' }));
  await nextTick();
  api.bindLobbyNotifications(opened);
  expect(opened).not.toHaveBeenCalled();
});

test('an open is accepted before the lobby exists, and sign-in then opens it', async () => {
  const accepted = send(openMessage({ kind: 'dm', peerId: 'ada' }));
  const opened = vi.fn();
  api.bindLobbyNotifications(opened);
  expect(await accepted).toEqual({ type: NOTIFICATION_ACCEPTED, requestId: 'open-1' });
  expect(opened).not.toHaveBeenCalled();

  session.setUser(authUser({ id: 'ada' }));
  await nextTick();
  expect(opened).toHaveBeenCalledWith({ kind: 'dm', peerId: 'ada' });
});

test('a target waits through signed-out and opens once that same browser signs in', async () => {
  session.setUser(null);
  await nextTick();
  const opened = vi.fn();
  await send(openMessage({ kind: 'room-message', roomId: 'abc123', messageId: 'm1' }));
  api.bindLobbyNotifications(opened);
  expect(opened).not.toHaveBeenCalled();

  session.setUser(authUser({ id: 'ada' }));
  await nextTick();
  expect(opened).toHaveBeenCalledWith({ kind: 'room-message', roomId: 'abc123', messageId: 'm1' });
});

test('logout and an account change drop a target that was not opened yet', async () => {
  session.setUser(authUser({ id: 'ada' }));
  await nextTick();
  await send(openMessage({ kind: 'dm', peerId: 'ada' }));
  session.clearSession();
  await nextTick();
  const afterLogout = vi.fn();
  const stop = api.bindLobbyNotifications(afterLogout);
  expect(afterLogout).not.toHaveBeenCalled();
  stop();

  session.setUser(authUser({ id: 'ada' }));
  await nextTick();
  await send(openMessage({ kind: 'dm', peerId: 'bob' }, 'open-2'));
  session.setUser(authUser({ id: 'bob' }));
  await nextTick();
  const afterSwitch = vi.fn();
  api.bindLobbyNotifications(afterSwitch);
  expect(afterSwitch).not.toHaveBeenCalled();
});

test('a target expires when the lobby is still not ready', async () => {
  vi.useFakeTimers();
  session.setUser(authUser({ id: 'ada' }));
  await nextTick();
  void send(openMessage({ kind: 'dm', peerId: 'ada' }));
  await vi.advanceTimersByTimeAsync(api.NOTIFICATION_PENDING_MS);
  const opened = vi.fn();
  api.bindLobbyNotifications(opened);
  expect(opened).not.toHaveBeenCalled();
});

test('a standalone call keeps its room and offers the message instead of opening it', async () => {
  calls.active = true;
  const openChat = vi.fn();
  const push = vi.spyOn(router, 'push');
  api.bindStandaloneRoom('abc123', openChat);

  await send(openMessage({ kind: 'room-message', roomId: 'abc123', messageId: 'm1' }, 'same'));
  expect(openChat).toHaveBeenCalledOnce();
  expect(offered).not.toHaveBeenCalled();
  expect(push).not.toHaveBeenCalled();

  await send(openMessage({ kind: 'room-message', roomId: 'other1', messageId: 'm9' }, 'other'));
  expect(openChat).toHaveBeenCalledOnce();
  expect(push).not.toHaveBeenCalled();
  expect(offered).toHaveBeenCalledOnce();
  offered.mock.lastCall?.[0]();
  await vi.waitFor(() => expect(push).toHaveBeenCalledWith('/app?room=other1&message=m9'));
});

test('a standalone page with no call navigates, and a private call becomes a DM first', async () => {
  const openChat = vi.fn();
  const push = vi.spyOn(router, 'push');
  api.bindStandaloneRoom('abc123', openChat);
  await send(openMessage({ kind: 'dm', peerId: 'ada' }));
  await vi.waitFor(() => expect(push).toHaveBeenCalledWith('/app?dm=ada'));
  expect(openChat).not.toHaveBeenCalled();

  calls.active = true;
  const realFetch = globalThis.fetch;
  vi.stubGlobal('fetch', async () => Response.json({ ok: true, peerUserId: 'ada' }));
  try {
    push.mockClear();
    await send(openMessage({ kind: 'private-call', callId: CALL }, 'call'));
    expect(offered).toHaveBeenCalledOnce();
    offered.mock.lastCall?.[0]();
    await vi.waitFor(() => expect(push).toHaveBeenCalledWith('/app?dm=ada'));
    expect(push.mock.calls.some(([href]) => typeof href === 'string' && href.includes('call='))).toBe(false);
  } finally {
    vi.stubGlobal('fetch', realFetch);
  }
});

test('a lobby that is in a call can open the target, and a standalone call cannot', async () => {
  calls.active = true;
  const stopLobby = api.bindLobbyNotifications(vi.fn());
  const inLobby = await send({
    type: NOTIFICATION_PROBE,
    requestId: 'lobby',
    target: { kind: 'dm', peerId: 'ada' }
  });
  expect(inLobby).toEqual({
    type: NOTIFICATION_PROBE_REPLY,
    requestId: 'lobby',
    inCall: true,
    canOpenWithoutLeaving: true
  });

  stopLobby();
  api.bindStandaloneRoom('abc123', vi.fn());
  const elsewhere = await send({
    type: NOTIFICATION_PROBE,
    requestId: 'room',
    target: { kind: 'room-message', roomId: 'other1', messageId: 'm1' }
  });
  expect(elsewhere).toMatchObject({ inCall: true, canOpenWithoutLeaving: false });
  const here = await send({
    type: NOTIFICATION_PROBE,
    requestId: 'here',
    target: { kind: 'room-message', roomId: 'abc123', messageId: 'm1' }
  });
  expect(here).toMatchObject({ inCall: true, canOpenWithoutLeaving: true });
});

test('a signed-in room invitation waits for the lobby and does not push the address itself', async () => {
  session.setUser(authUser({ id: 'ada' }));
  await nextTick();
  const push = vi.spyOn(router, 'push');
  await send(openMessage({ kind: 'room', roomId: 'abc123' }));
  expect(push).not.toHaveBeenCalled();
  const opened = vi.fn();
  api.bindLobbyNotifications(opened);
  expect(opened).toHaveBeenCalledWith({ kind: 'room', roomId: 'abc123' });
  expect(push).not.toHaveBeenCalled();
});

test('a signed-in page that already has the lobby opens a room invitation at once', async () => {
  session.setUser(authUser({ id: 'ada' }));
  await nextTick();
  const opened = vi.fn();
  api.bindLobbyNotifications(opened);
  await send(openMessage({ kind: 'room', roomId: 'abc123' }));
  expect(opened).toHaveBeenCalledWith({ kind: 'room', roomId: 'abc123' });
});

test('a target accepted before sign-in opens once the lobby mounts afterwards', async () => {
  session.setUser(null);
  await nextTick();
  await send(openMessage({ kind: 'dm', peerId: 'ada' }));
  session.setUser(authUser({ id: 'ada' }));
  await nextTick();
  const opened = vi.fn();
  api.bindLobbyNotifications(opened);
  expect(opened).toHaveBeenCalledWith({ kind: 'dm', peerId: 'ada' });
});

test('a signed-out guest opens a room invitation at /r/<id> and does not wait out the hold', async () => {
  const push = vi.spyOn(router, 'push');
  await send(openMessage({ kind: 'room', roomId: 'abc123' }));
  expect(push).not.toHaveBeenCalled();

  session.setUser(null);
  await nextTick();
  await vi.waitFor(() => expect(push).toHaveBeenCalledWith('/r/abc123'));
});

test('a standalone room invitation shows that room and toasts any other while the call lasts', async () => {
  calls.active = true;
  const openChat = vi.fn();
  const push = vi.spyOn(router, 'push');
  api.bindStandaloneRoom('abc123', openChat);

  await send(openMessage({ kind: 'room', roomId: 'abc123' }, 'here'));
  expect(openChat).not.toHaveBeenCalled();
  expect(offered).not.toHaveBeenCalled();
  expect(push).not.toHaveBeenCalled();

  await send(openMessage({ kind: 'room', roomId: 'other1' }, 'other'));
  expect(push).not.toHaveBeenCalled();
  expect(offered).toHaveBeenCalledOnce();
  offered.mock.lastCall?.[0]();
  await vi.waitFor(() => expect(push).toHaveBeenCalledWith('/r/other1'));
});

test('a standalone page with no call follows a room invitation, and the same room stays', async () => {
  const openChat = vi.fn();
  const push = vi.spyOn(router, 'push');
  api.bindStandaloneRoom('abc123', openChat);

  await send(openMessage({ kind: 'room', roomId: 'abc123' }, 'here'));
  expect(push).not.toHaveBeenCalled();
  expect(openChat).not.toHaveBeenCalled();

  await send(openMessage({ kind: 'room', roomId: 'other1' }, 'other'));
  await vi.waitFor(() => expect(push).toHaveBeenCalledWith('/r/other1'));
});

test('a room invitation can be opened without leaving only from that room', async () => {
  calls.active = true;
  const voice = (await import('@voiceroom/call/engine/core/voice-session.store')).useVoiceSessionStore();
  voice.setConnectedVoiceRoom('abc123');
  api.bindLobbyNotifications(vi.fn());

  const here = await send({
    type: NOTIFICATION_PROBE,
    requestId: 'here',
    target: { kind: 'room', roomId: 'abc123' }
  });
  expect(here).toMatchObject({ inCall: true, canOpenWithoutLeaving: true });

  const elsewhere = await send({
    type: NOTIFICATION_PROBE,
    requestId: 'else',
    target: { kind: 'room', roomId: 'other1' }
  });
  expect(elsewhere).toMatchObject({ inCall: true, canOpenWithoutLeaving: false });

  const chat = await send({
    type: NOTIFICATION_PROBE,
    requestId: 'chat',
    target: { kind: 'dm', peerId: 'ada' }
  });
  expect(chat).toMatchObject({ inCall: true, canOpenWithoutLeaving: true });
});

test('a chunk that fails while a notification is moving a call is not reloaded', async () => {
  const failing = failingRouter();
  api.installNotificationOpenListener(failing, offered);
  const load = vi.fn<(href: string) => void>();
  loadFailedPagesInFull(failing, load, api.notificationReloadAllowed);
  await failing.push('/');
  calls.active = true;
  await api.navigateForNotification(failing, '/privacy');
  expect(load).not.toHaveBeenCalled();

  calls.active = false;
  await api.navigateForNotification(failing, '/privacy');
  expect(load).toHaveBeenCalledWith('/privacy');
});

test('accepting a target holds that reload only while the call is still up', async () => {
  const failing = failingRouter();
  api.installNotificationOpenListener(failing, offered);
  const load = vi.fn<(href: string) => void>();
  loadFailedPagesInFull(failing, load, api.notificationReloadAllowed);
  await failing.push('/');
  calls.active = true;
  void send(openMessage({ kind: 'dm', peerId: 'ada' }));
  await failing.push('/privacy').catch(() => undefined);
  expect(load).not.toHaveBeenCalled();

  calls.active = false;
  await failing.push('/privacy').catch(() => undefined);
  expect(load).toHaveBeenCalledWith('/privacy');
});
