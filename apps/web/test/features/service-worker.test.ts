// The service worker shows a push only when no window is being looked at, and
// a click asks an open app window to open the target itself. It never reloads
// that window: a reload would drop a call.

import { beforeEach, expect, test, vi, type Mock } from 'vitest';
import { isRecord } from '@voiceroom/shared/guards';
import {
  NOTIFICATION_ACCEPTED,
  NOTIFICATION_OPEN,
  NOTIFICATION_PROBE,
  NOTIFICATION_PROBE_REPLY
} from '@voiceroom/shared/notification-target';
import { buildProviderPayload, callPushTag, type CallPushPayload } from '@voiceroom/shared/notifications';
import { freshImport } from '../helpers/fresh-module.ts';
import { defined } from '../helpers/assert.ts';

type Handler = (event: Record<string, unknown>) => void;
type Capability = { inCall: boolean; canOpenWithoutLeaving: boolean };
type FakeWindow = {
  url: string;
  visibilityState: string;
  focused: boolean;
  frameType: 'auxiliary' | 'nested' | 'none' | 'top-level';
  navigate: ReturnType<typeof vi.fn>;
  focus: ReturnType<typeof vi.fn>;
  messages: unknown[];
  postMessage: (message: unknown, transfer?: Transferable[]) => void;
};

const ORIGIN = 'https://voiceroom.ru';
const idle: Capability = { inCall: false, canOpenWithoutLeaving: true };
let handlers: Record<string, Handler>;
let windows: FakeWindow[];
let showNotification: Mock<(title: string, options: NotificationOptions) => Promise<void>>;
let openWindow: ReturnType<typeof vi.fn>;
let getNotifications: Mock<(options?: { tag?: string }) => Promise<Array<{ tag: string; close(): void }>>>;
let workerNavigator: { userAgent: string };
let workerLocation: { origin: string };
const callId = '5acc9260-4005-4551-84ef-006e7d7f848b';

function callPush(type: CallPushPayload['type'], attempt: number, revision: number): CallPushPayload {
  const tag = callPushTag(callId, type === 'call.missed' ? 'missed' : attempt);
  return {
    type,
    attempt,
    revision,
    tag,
    callId,
    contractVersion: 1,
    expiresAt: Date.now() + 45_000,
    dedupeKey: `${tag}:${revision}`,
    url: '/?dm=ada'
  };
}

function replies(capability: Capability, accept = true): (message: unknown, port: MessagePort) => void {
  return (message, port) => {
    if (!isRecord(message) || typeof message.requestId !== 'string') return;
    if (message.type === NOTIFICATION_PROBE) {
      port.postMessage({ type: NOTIFICATION_PROBE_REPLY, requestId: message.requestId, ...capability });
      return;
    }
    if (message.type === NOTIFICATION_OPEN && accept) {
      port.postMessage({ type: NOTIFICATION_ACCEPTED, requestId: message.requestId });
    }
  };
}

function receivedOpen(client: FakeWindow): boolean {
  return client.messages.some((message) => isRecord(message) && message.type === NOTIFICATION_OPEN);
}

function fakeWindow(
  extra: Partial<Omit<FakeWindow, 'postMessage' | 'messages'>> & {
    answer?: (message: unknown, port: MessagePort) => void;
  } = {}
): FakeWindow {
  const messages: unknown[] = [];
  const { answer, ...rest } = extra;
  const client: FakeWindow = {
    url: `${ORIGIN}/app`,
    visibilityState: 'hidden',
    focused: false,
    frameType: 'top-level',
    navigate: vi.fn(async () => {}),
    focus: vi.fn(async () => {}),
    messages,
    postMessage(message: unknown, transfer?: Transferable[]) {
      messages.push(message);
      const port = transfer?.[0];
      if (port instanceof MessagePort && answer) answer(message, port);
    }
  };
  if (rest.url !== undefined) client.url = rest.url;
  if (rest.visibilityState !== undefined) client.visibilityState = rest.visibilityState;
  if (rest.focused !== undefined) client.focused = rest.focused;
  if (rest.frameType !== undefined) client.frameType = rest.frameType;
  if (rest.navigate !== undefined) client.navigate = rest.navigate;
  if (rest.focus !== undefined) client.focus = rest.focus;
  return client;
}

beforeEach(async () => {
  handlers = {};
  windows = [];
  showNotification = vi.fn<(title: string, options: NotificationOptions) => Promise<void>>(async () => {});
  openWindow = vi.fn(async () => null);
  getNotifications = vi.fn(async () => []);
  workerNavigator = {
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/146.0 Safari/537.36'
  };
  workerLocation = { origin: ORIGIN };
  const cache = new Map<string, Response>();
  vi.stubGlobal('self', {
    navigator: workerNavigator,
    location: workerLocation,
    addEventListener: (type: string, handler: Handler) => {
      handlers[type] = handler;
    },
    clients: { matchAll: async () => windows, openWindow },
    registration: { showNotification, getNotifications },
    caches: {
      open: async () => ({
        match: async (key: string) => cache.get(key)?.clone(),
        put: async (key: string, response: Response) => {
          cache.set(key, response);
        }
      })
    }
  });
  await freshImport(() => import('../../src/service-worker.ts'));
});

async function fire(type: string, event: Record<string, unknown>): Promise<void> {
  let done: Promise<unknown> = Promise.resolve();
  defined(handlers[type], 'handlers[type]')({ ...event, waitUntil: (promise: Promise<unknown>) => (done = promise) });
  await done;
}

// NotificationOptions types its data as any; read it as unknown.
const dataOf = (options: { data?: unknown }): unknown => options.data;

const push = (payload: unknown) => fire('push', { data: { json: () => payload, text: () => '' } });

test('a push is shown while no window is in front, and suppressed for a focused visible one', async () => {
  windows = [fakeWindow({ visibilityState: 'visible', focused: false })];
  await push({ title: 'Ада', body: 'привет', url: '/?dm=ada', tag: 'dm:ada' });
  const [title, options] = defined(showNotification.mock.calls[0], 'shown notification');
  const data = dataOf(options);
  expect([title, options.body, options.tag]).toEqual(['Ада', 'привет', 'dm:ada']);
  expect(data).toHaveProperty('url', '/?dm=ada');

  showNotification.mockClear();
  windows = [fakeWindow({ visibilityState: 'visible', focused: true })];
  await push({ title: 'Ада', body: 'ещё' });
  expect(showNotification).not.toHaveBeenCalled();
});

test('an expired push is dropped', async () => {
  await push({ title: 'Звонок', expiresAt: Date.now() - 1 });
  expect(showNotification).not.toHaveBeenCalled();
});

test('a click asks an open app window to open the target, and never another site', async () => {
  const open = fakeWindow({ answer: replies(idle) });
  windows = [open];
  const close = vi.fn();
  await fire('notificationclick', { notification: { close, data: { url: '/?room=abc123&message=m1' } } });
  expect(close).toHaveBeenCalled();
  expect(open.navigate).not.toHaveBeenCalled();
  expect(receivedOpen(open)).toBe(true);
  expect(open.focus).toHaveBeenCalled();
  expect(openWindow).not.toHaveBeenCalled();

  windows = [];
  await fire('notificationclick', { notification: { close, data: { url: 'https://evil.example/phish' } } });
  expect(openWindow).toHaveBeenCalledWith(`${ORIGIN}/app`);
});

test('a mention push from the API opens its room and message when clicked', async () => {
  const payload = buildProviderPayload({
    id: 'n1',
    roomId: 'abc123',
    sourceMessageId: 'm1',
    actorUserId: 'u1',
    reasons: ['mention'],
    revision: 2,
    body: '@ada hi'
  });
  await push(JSON.parse(JSON.stringify(payload)));
  const shownOptions: { data?: unknown } | undefined = showNotification.mock.lastCall?.[1];
  const shown = shownOptions?.data;

  const open = fakeWindow({ answer: replies(idle) });
  windows = [open];
  await fire('notificationclick', { notification: { close: vi.fn(), data: shown } });
  expect(open.navigate).not.toHaveBeenCalled();
  expect(receivedOpen(open)).toBe(true);
  expect(open.messages).toContainEqual(
    expect.objectContaining({ target: { kind: 'room-message', roomId: 'abc123', messageId: 'm1' } })
  );
});

test('a dismissal closes the current tag even when focused and prevents replay after worker restart', async () => {
  await push(callPush('call.incoming', 1, 1));
  expect(showNotification).toHaveBeenCalledOnce();
  const close = vi.fn();
  getNotifications.mockResolvedValueOnce([{ tag: callPushTag(callId, 1), close }]);
  windows = [fakeWindow({ visibilityState: 'visible', focused: true })];
  await push(callPush('call.state', 1, 3));
  expect(close).toHaveBeenCalledOnce();
  expect(getNotifications).toHaveBeenLastCalledWith({ tag: callPushTag(callId, 1) });

  windows = [];
  await freshImport(() => import('../../src/service-worker.ts'));
  await push(callPush('call.incoming', 1, 2));
  await push({ ...callPush('call.incoming', 2, 4), expiresAt: Date.now() });
  await push({ ...callPush('call.incoming', 2, 4), contractVersion: 2 });
  expect(showNotification).toHaveBeenCalledOnce();
  await push(callPush('call.incoming', 2, 4));
  expect(showNotification).toHaveBeenCalledTimes(2);
});

test('missed and incoming use different tags and a later connection retracts the miss', async () => {
  const missed = callPush('call.missed', 1, 2);
  await push(callPush('call.state', 1, 2));
  await push(missed);
  await push(missed);
  expect(showNotification).toHaveBeenCalledOnce();
  const close = vi.fn();
  getNotifications.mockImplementation(async (filter) =>
    filter?.tag === missed.tag ? [{ tag: missed.tag, close }] : []
  );
  await push({ ...callPush('call.state', 2, 5), dismissMissed: true });
  await push(missed);
  expect(close).toHaveBeenCalledOnce();
  expect(showNotification).toHaveBeenCalledOnce();
});

test('a newer attempt dismissal fences an older incoming push', async () => {
  await push(callPush('call.state', 2, 6));
  await push(callPush('call.incoming', 1, 1));
  expect(showNotification).not.toHaveBeenCalled();
});

test('a phone browser shows messages and calls', async () => {
  workerNavigator.userAgent = 'Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36 Chrome/146.0 Mobile Safari/537.36';
  await push({ title: 'Ада', body: 'привет' });
  await push(callPush('call.incoming', 1, 1));
  expect(showNotification).toHaveBeenCalledTimes(2);

  windows = [fakeWindow({ visibilityState: 'visible', focused: true })];
  await push({ title: 'Ада', body: 'ещё' });
  expect(showNotification).toHaveBeenCalledTimes(2);
});

test('an iPhone shows a push even over a focused window, or iOS would drop the subscription', async () => {
  workerNavigator.userAgent =
    'Mozilla/5.0 (iPhone; CPU iPhone OS 17_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.6 Mobile/15E148 Safari/604.1';
  windows = [fakeWindow({ visibilityState: 'visible', focused: true })];
  await push({ title: 'Ада', body: 'привет' });
  await push(callPush('call.incoming', 1, 1));
  expect(showNotification).toHaveBeenCalledTimes(2);
});

test('call clicks with no app window open the DM on the app, and a failed lookup goes home', async () => {
  await push(callPush('call.incoming', 1, 1));
  const shown = showNotification.mock.lastCall?.[1];
  await fire('notificationclick', { notification: { close: vi.fn(), data: shown && dataOf(shown) } });
  expect(openWindow).toHaveBeenLastCalledWith(`${ORIGIN}/app?dm=ada`);

  const realFetch = globalThis.fetch;
  const fetchTarget = vi.fn(async () => Response.json({ ok: true, peerUserId: 'private-peer' }));
  vi.stubGlobal('fetch', fetchTarget);
  try {
    const privateCall = { ...callPush('call.missed', 1, 2), url: `/?call=${callId}`, expiresAt: Date.now() - 1 };
    const click = (data: CallPushPayload) => fire('notificationclick', { notification: { close: vi.fn(), data } });
    await click(privateCall);
    expect(fetchTarget).toHaveBeenCalledWith(
      `/api/call-rings/notification/${callId}`,
      expect.objectContaining({ cache: 'no-store' })
    );
    expect(openWindow).toHaveBeenLastCalledWith(`${ORIGIN}/app?dm=private-peer`);
    await click({ ...privateCall, url: '/r/private-room' });
    expect(openWindow).toHaveBeenLastCalledWith(`${ORIGIN}/app`);
    fetchTarget.mockRejectedValueOnce(new Error('offline'));
    await click(privateCall);
    expect(openWindow).toHaveBeenLastCalledWith(`${ORIGIN}/app`);
  } finally {
    vi.stubGlobal('fetch', realFetch);
  }
});

test('a click prefers the call that can show the target over a focused idle window', async () => {
  const focused = fakeWindow({
    focused: true,
    visibilityState: 'visible',
    answer: replies(idle)
  });
  const calling = fakeWindow({
    url: `${ORIGIN}/r/abc123`,
    answer: replies({ inCall: true, canOpenWithoutLeaving: true })
  });
  windows = [focused, calling];
  await fire('notificationclick', { notification: { close: vi.fn(), data: { url: '/?room=abc123&message=m1' } } });
  expect(receivedOpen(calling)).toBe(true);
  expect(receivedOpen(focused)).toBe(false);
  expect(calling.focus).toHaveBeenCalled();
  expect(focused.navigate).not.toHaveBeenCalled();
  expect(calling.navigate).not.toHaveBeenCalled();
  expect(openWindow).not.toHaveBeenCalled();
});

test('a window that never answers is left alone and a new one opens', async () => {
  const silent = fakeWindow();
  windows = [silent];
  await fire('notificationclick', { notification: { close: vi.fn(), data: { url: '/?dm=ada' } } });
  expect(silent.navigate).not.toHaveBeenCalled();
  expect(receivedOpen(silent)).toBe(false);
  expect(openWindow).toHaveBeenCalledWith(`${ORIGIN}/app?dm=ada`);
});

test('a public page and a nested frame are not asked, and the app opens beside them', async () => {
  const site = fakeWindow({ url: `${ORIGIN}/`, answer: replies(idle) });
  const nested = fakeWindow({ frameType: 'nested', answer: replies(idle) });
  windows = [site, nested];
  await fire('notificationclick', { notification: { close: vi.fn(), data: { url: '/?dm=ada' } } });
  expect(site.messages).toEqual([]);
  expect(nested.messages).toEqual([]);
  expect(site.navigate).not.toHaveBeenCalled();
  expect(openWindow).toHaveBeenCalledWith(`${ORIGIN}/app?dm=ada`);
});

test('a reply after the deadline does not take the click', async () => {
  const late = fakeWindow({
    answer: (message, port) => {
      setTimeout(() => {
        try {
          if (!isRecord(message) || typeof message.requestId !== 'string' || message.type !== NOTIFICATION_PROBE)
            return;
          port.postMessage({
            type: NOTIFICATION_PROBE_REPLY,
            requestId: message.requestId,
            inCall: false,
            canOpenWithoutLeaving: true
          });
        } catch {
          // The worker has closed the port.
        }
      }, 700);
    }
  });
  windows = [late];
  await fire('notificationclick', { notification: { close: vi.fn(), data: { url: '/?dm=ada' } } });
  expect(openWindow).toHaveBeenCalledTimes(1);
  expect(openWindow).toHaveBeenCalledWith(`${ORIGIN}/app?dm=ada`);
  expect(late.navigate).not.toHaveBeenCalled();
  await new Promise((resolve) => setTimeout(resolve, 300));
  expect(openWindow).toHaveBeenCalledTimes(1);
});

test('a window that cannot be focused still receives the target', async () => {
  const open = fakeWindow({
    answer: replies(idle),
    focus: vi.fn(() => Promise.reject(new Error('focus refused')))
  });
  windows = [open];
  await fire('notificationclick', { notification: { close: vi.fn(), data: { url: '/?dm=ada' } } });
  expect(receivedOpen(open)).toBe(true);
  expect(openWindow).not.toHaveBeenCalled();
});

test('a refused or missing new window does not fail the click', async () => {
  openWindow.mockRejectedValueOnce(new Error('blocked'));
  await fire('notificationclick', { notification: { close: vi.fn(), data: { url: 'https://evil.example/phish' } } });
  openWindow.mockResolvedValueOnce(null);
  await fire('notificationclick', { notification: { close: vi.fn(), data: { url: '/?room=r1&message=m1' } } });
  expect(openWindow).toHaveBeenCalledTimes(2);
  expect(openWindow).toHaveBeenLastCalledWith(`${ORIGIN}/app`);
});

test('a private-call lookup that never answers still opens the app', async () => {
  const realFetch = globalThis.fetch;
  vi.stubGlobal('fetch', () => new Promise<Response>(() => {}));
  try {
    const started = Date.now();
    await fire('notificationclick', {
      notification: { close: vi.fn(), data: { ...callPush('call.missed', 1, 2), url: `/?call=${callId}` } }
    });
    expect(Date.now() - started).toBeLessThan(1500);
    expect(openWindow).toHaveBeenCalledWith(`${ORIGIN}/app`);
  } finally {
    vi.stubGlobal('fetch', realFetch);
  }
});

test('an open window accepts a private call without the worker looking the peer up', async () => {
  const realFetch = globalThis.fetch;
  const fetchTarget = vi.fn();
  vi.stubGlobal('fetch', fetchTarget);
  try {
    const open = fakeWindow({ answer: replies({ inCall: true, canOpenWithoutLeaving: true }) });
    windows = [open];
    await fire('notificationclick', {
      notification: { close: vi.fn(), data: { ...callPush('call.incoming', 1, 1), url: `/?call=${callId}` } }
    });
    expect(fetchTarget).not.toHaveBeenCalled();
    expect(receivedOpen(open)).toBe(true);
    expect(open.navigate).not.toHaveBeenCalled();
    expect(openWindow).not.toHaveBeenCalled();
  } finally {
    vi.stubGlobal('fetch', realFetch);
  }
});

test('a room invitation with no window opens /r/<id>, on a shared host and on the app host', async () => {
  await fire('notificationclick', { notification: { close: vi.fn(), data: { url: '/r/abc123' } } });
  expect(openWindow).toHaveBeenCalledWith(`${ORIGIN}/r/abc123`);

  openWindow.mockClear();
  workerLocation.origin = 'https://app.voiceroom.ru';
  await fire('notificationclick', { notification: { close: vi.fn(), data: { url: '/r/abc123' } } });
  expect(openWindow).toHaveBeenCalledWith('https://app.voiceroom.ru/r/abc123');
});

test('an open window takes a room invitation without navigating', async () => {
  const open = fakeWindow({ answer: replies(idle) });
  windows = [open];
  await fire('notificationclick', { notification: { close: vi.fn(), data: { url: '/r/abc123' } } });
  expect(open.navigate).not.toHaveBeenCalled();
  expect(openWindow).not.toHaveBeenCalled();
  const opened = open.messages.find((message) => isRecord(message) && message.type === NOTIFICATION_OPEN);
  expect(opened).toMatchObject({ target: { kind: 'room', roomId: 'abc123' } });
});

test('legal and widget pages are not asked, and the sign-in pages are', async () => {
  const privacy = fakeWindow({ url: `${ORIGIN}/privacy`, answer: replies(idle) });
  const terms = fakeWindow({ url: `${ORIGIN}/terms`, answer: replies(idle) });
  const licenses = fakeWindow({ url: `${ORIGIN}/licenses`, answer: replies(idle) });
  const widgets = fakeWindow({ url: `${ORIGIN}/widgets`, answer: replies(idle) });
  const register = fakeWindow({ url: `${ORIGIN}/register`, answer: replies(idle) });
  const login = fakeWindow({
    url: `${ORIGIN}/login`,
    focused: true,
    visibilityState: 'visible',
    answer: replies(idle)
  });
  windows = [privacy, terms, licenses, widgets, register, login];
  await fire('notificationclick', { notification: { close: vi.fn(), data: { url: '/r/abc123' } } });
  expect(privacy.messages).toEqual([]);
  expect(terms.messages).toEqual([]);
  expect(licenses.messages).toEqual([]);
  expect(widgets.messages).toEqual([]);
  expect(register.messages.length).toBeGreaterThan(0);
  expect(receivedOpen(login)).toBe(true);
  expect(openWindow).not.toHaveBeenCalled();
  expect(login.navigate).not.toHaveBeenCalled();
});

test('a cold start on the app host opens at /, including a window already on that root', async () => {
  workerLocation.origin = 'https://app.voiceroom.ru';
  await fire('notificationclick', { notification: { close: vi.fn(), data: { url: '/?dm=ada' } } });
  expect(openWindow).toHaveBeenCalledWith('https://app.voiceroom.ru/?dm=ada');

  openWindow.mockClear();
  const home = fakeWindow({ url: 'https://app.voiceroom.ru/', answer: replies(idle) });
  windows = [home];
  await fire('notificationclick', { notification: { close: vi.fn(), data: { url: '/?dm=ada' } } });
  expect(receivedOpen(home)).toBe(true);
  expect(openWindow).not.toHaveBeenCalled();
});
