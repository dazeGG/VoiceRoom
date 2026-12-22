import { expect, test, vi } from 'vitest';
import { createMemoryHistory, createRouter } from 'vue-router';
import { foregroundEntrySource, startConversionCapture } from '@/platform/conversion-capture';
import { createPinia, setActivePinia } from 'pinia';
import { useLobbyRouting } from '@/features/home/model/use-lobby-routing';
import { useRoomNavigationStore } from '@/features/home/model/room-navigation.store';
import { setDesktopWindowVisible } from '@/platform/app-visibility';
import { shallowPush } from '@/shared/utils/shallow-routing';
import { takeStartRoomRequest } from '@/features/home/model/start-room-request';
import { stubFetch } from '../fixtures/fetch';

test('classifies only room links, the CTA marker, the desktop bridge, listed campaigns and bare direct entries', () => {
  const guess = (path: string, routeRoom = '', desktop = false, referrer = '') =>
    foregroundEntrySource(new URL(path, 'https://app.example.test'), referrer, desktop, routeRoom);
  expect(guess('/r/room?entry=site', 'room', true)).toBe('invite');
  expect(guess('/app?entry=site', '', true)).toBe('desktop');
  expect(guess('/app?entry=site&raw=secret')).toBe('public_site_cta');
  expect(guess('/app?start=room')).toBe('public_site_cta');
  expect(guess('/app?start=room', '', true)).toBe('desktop');
  expect(guess('/r/room?start=room', 'room')).toBe('invite');
  expect(guess('/app?utm_campaign=community&utm_medium=secret')).toBe('campaign');
  expect(guess('/app?utm_campaign=private')).toBe('unknown');
  expect(guess('/app', '', false, 'https://referrer.example.test/secret')).toBe('unknown');
  expect(guess('/login')).toBe('unknown');
  expect(guess('/app')).toBe('direct');
});

function makeRouter() {
  return createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/app', component: {}, meta: { routeId: '/app' } },
      { path: '/r/:roomId', component: {}, meta: { routeId: '/r/[roomId]' } }
    ]
  });
}

test('a site entry is captured even when the home route consumes it before the app is visible', async () => {
  const router = makeRouter();
  const { calls } = stubFetch({ 'POST /api/metrics/conversion': { body: { ok: true } } });
  window.history.replaceState(null, '', '/app?start=room');
  setDesktopWindowVisible(false);
  const stop = startConversionCapture(router);
  try {
    await router.push('/app?start=room');
    expect(takeStartRoomRequest(router.currentRoute.value, router)).toBe(true);
    await vi.waitFor(() => expect(router.currentRoute.value.fullPath).toBe('/app'));
    window.history.replaceState(null, '', '/app');
    setDesktopWindowVisible(true);
    expect(calls[0]?.body).toMatchObject({ kind: 'sighting', source: 'public_site_cta' });
  } finally {
    stop();
    window.history.replaceState(null, '', '/app');
    setDesktopWindowVisible(true);
  }
});

test('one visible sighting per load, another only after thirty hidden minutes, and no referer on intake', async () => {
  const routes = makeRouter();
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
  const clock = vi.spyOn(performance, 'now').mockReturnValue(0);
  const { calls, fetchMock } = stubFetch({ 'POST /api/metrics/conversion': { body: { ok: true } } });
  setDesktopWindowVisible(false);
  await routes.push('/r/first');
  const stop = startConversionCapture(routes);
  try {
    expect(calls).toHaveLength(0);
    setDesktopWindowVisible(true);
    expect(calls[0]?.body).toMatchObject({ kind: 'sighting', source: 'invite', roomId: 'first' });
    expect(fetchMock.mock.calls[0]?.[1]?.referrerPolicy).toBe('no-referrer');
    setDesktopWindowVisible(false);
    clock.mockReturnValue(29 * 60_000);
    setDesktopWindowVisible(true);
    expect(calls).toHaveLength(1);
    setDesktopWindowVisible(false);
    clock.mockReturnValue(59 * 60_000);
    setDesktopWindowVisible(true);
    expect(calls[1]?.body).toEqual({ kind: 'sighting', guestId: localStorage.getItem('voice-room:guest-id') });
  } finally {
    stop();
    visibility.mockRestore();
    clock.mockRestore();
    setDesktopWindowVisible(true);
  }
});

test('a desktop link records an open in a running shell with shallow routing', async () => {
  const router = makeRouter();
  await router.push('/app');
  const { calls } = stubFetch({ 'POST /api/metrics/conversion': { body: { ok: true } } });
  const stop = startConversionCapture(router);
  setActivePinia(createPinia());
  window.history.replaceState(null, '', '/app');
  let onLink: (payload: unknown) => void = () => {};
  vi.stubGlobal('voiceRoomDesktopLinks', {
    onOpen(listener: (payload: unknown) => void) {
      onLink = listener;
    }
  });
  const routing = useLobbyRouting(
    {
      mode: 'friends',
      openDm: vi.fn(async () => {}),
      showHome: vi.fn(),
      view: 'home',
      selectedFriendId: null
    },
    { left: vi.fn() },
    router
  );
  const stopRouting = routing.start();
  try {
    onLink({ kind: 'room', roomId: 'linked' });
    await vi.waitFor(() => expect(router.currentRoute.value.path).toBe('/r/linked'));
    expect(useRoomNavigationStore().explicitJoin).toBe(false);
    expect(calls.map(({ body }) => body)).toMatchObject([
      { kind: 'sighting' },
      { kind: 'link_open', roomId: 'linked' }
    ]);
  } finally {
    stopRouting();
    stop();
    window.history.replaceState(null, '', '/app');
  }
});

test('a shallow room preview never records a link open', async () => {
  const router = makeRouter();
  await router.push('/app');
  const { calls } = stubFetch({ 'POST /api/metrics/conversion': { body: { ok: true } } });
  const stop = startConversionCapture(router);
  try {
    await shallowPush(router, '/r/preview');
    expect(calls.map(({ body }) => body)).toMatchObject([{ kind: 'sighting' }]);
  } finally {
    stop();
    window.history.replaceState(null, '', '/app');
  }
});

test.each([
  ['being opened after creation', 'created'],
  ['returning to a room', 'return']
] as const)('a room %s only records the app sighting', async (_title, reason) => {
  vi.resetModules();
  const { markInAppRoomNavigation, initialRoomEntryReason } = await import('@/platform/open-in-app');
  const { startConversionCapture: start } = await import('@/platform/conversion-capture');
  const router = makeRouter();
  await router.push('/r/room');
  markInAppRoomNavigation(reason);
  const { calls } = stubFetch({ 'POST /api/metrics/conversion': { body: { ok: true } } });
  const stop = start(router);
  try {
    expect(initialRoomEntryReason()).toBe(reason);
    expect(calls.map(({ body }) => body)).toMatchObject([{ kind: 'sighting' }]);
    expect(calls[0]?.body).not.toHaveProperty('roomId');
  } finally {
    stop();
  }
});

test('a browser reload on a room path has no link open', async () => {
  vi.resetModules();
  const navigationType = vi
    .spyOn(performance, 'getEntriesByType')
    .mockImplementation((type) =>
      type === 'navigation'
        ? [{ type: 'reload', name: '/r/room', startTime: 0, duration: 0, entryType: 'navigation', toJSON: () => ({}) }]
        : []
    );
  const { startConversionCapture: start } = await import('@/platform/conversion-capture');
  const router = makeRouter();
  await router.push('/r/room');
  const { calls } = stubFetch({ 'POST /api/metrics/conversion': { body: { ok: true } } });
  const stop = start(router);
  try {
    expect(calls.map(({ body }) => body)).toMatchObject([{ kind: 'sighting' }]);
    expect(calls[0]?.body).not.toHaveProperty('roomId');
  } finally {
    stop();
    navigationType.mockRestore();
  }
});

test('a phone on a desktop-only screen sends nothing, but a room link still counts', async () => {
  vi.resetModules();
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(
    'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/126.0 Mobile Safari/537.36'
  );
  Object.defineProperty(navigator, 'maxTouchPoints', { configurable: true, value: 5 });
  const { startConversionCapture: start } = await import('@/platform/conversion-capture');
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/login', component: {}, meta: { routeId: '/login' } },
      { path: '/r/:roomId', component: {}, meta: { routeId: '/r/[roomId]' } }
    ]
  });
  await router.push('/login');
  const { calls } = stubFetch({ 'POST /api/metrics/conversion': { body: { ok: true } } });
  const stop = start(router);
  try {
    expect(calls).toHaveLength(0);
    await router.push('/r/room');
    expect(calls.map(({ body }) => body)).toMatchObject([{ kind: 'sighting' }]);
  } finally {
    stop();
    vi.restoreAllMocks();
    Reflect.deleteProperty(navigator, 'maxTouchPoints');
  }
});
