import { expect, test, vi } from 'vitest';
import { createMemoryHistory, createRouter } from 'vue-router';
import { foregroundEntrySource, startConversionCapture } from '@/platform/conversion-capture';
import { setDesktopWindowVisible } from '@/platform/app-visibility';
import { shallowPush } from '@/shared/utils/shallow-routing';
import { stubFetch } from '../fixtures/fetch';

test('classifies only room links, the CTA marker, the desktop bridge, listed campaigns and bare direct entries', () => {
  const guess = (path: string, routeRoom = '', desktop = false, referrer = '') =>
    foregroundEntrySource(new URL(path, 'https://app.example.test'), referrer, desktop, routeRoom);
  expect(guess('/r/room?entry=site', 'room', true)).toBe('invite');
  expect(guess('/app?entry=site', '', true)).toBe('desktop');
  expect(guess('/app?entry=site&raw=secret')).toBe('public_site_cta');
  expect(guess('/app?utm_campaign=community&utm_medium=secret')).toBe('campaign');
  expect(guess('/app?utm_campaign=private')).toBe('unknown');
  expect(guess('/app', '', false, 'https://referrer.example.test/secret')).toBe('unknown');
  expect(guess('/login')).toBe('unknown');
  expect(guess('/app')).toBe('direct');
});

test('one visible sighting per load, another only after a long hidden interval, and no open on shallow navigation', async () => {
  const routes = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/app', component: {}, meta: { routeId: '/app' } },
      { path: '/r/:roomId', component: {}, meta: { routeId: '/r/[roomId]' } }
    ]
  });
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
  const clock = vi.spyOn(performance, 'now').mockReturnValue(0);
  const { calls } = stubFetch({ 'POST /api/metrics/conversion': { body: { ok: true } } });
  setDesktopWindowVisible(false);
  await routes.push('/r/first');
  const stop = startConversionCapture(routes);
  try {
    expect(calls).toHaveLength(0);
    setDesktopWindowVisible(true);
    expect(calls[0]?.body).toMatchObject({ kind: 'sighting', source: 'invite', roomId: 'first' });
    setDesktopWindowVisible(false);
    clock.mockReturnValue(29 * 60_000);
    setDesktopWindowVisible(true);
    expect(calls).toHaveLength(1);
    setDesktopWindowVisible(false);
    clock.mockReturnValue(59 * 60_000);
    setDesktopWindowVisible(true);
    expect(calls[1]?.body).toEqual({ kind: 'sighting', guestId: localStorage.getItem('voice-room:guest-id') });
    await shallowPush(routes, '/r/preview');
    expect(calls).toHaveLength(2);
    await routes.push('/r/second');
    expect(calls[2]?.body).toMatchObject({ kind: 'link_open', roomId: 'second' });
    expect(Object.keys(calls[2]?.body ?? {}).sort()).toEqual(['guestId', 'kind', 'roomId']);
  } finally {
    stop();
    visibility.mockRestore();
    clock.mockRestore();
    setDesktopWindowVisible(true);
  }
});
