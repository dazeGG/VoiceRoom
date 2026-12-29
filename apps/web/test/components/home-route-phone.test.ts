// The app entry on a phone: a signed-in person gets the lobby with chats even
// when the calls service does not answer.

import { screen } from '@testing-library/vue';
import { afterEach, expect, test, vi } from 'vitest';
import HomeRoute from '@/features/home/HomeRoute.vue';
// The route loads the lobby lazily; loaded here, the test does not wait for its chunk.
import '@/features/home/LobbyPage.vue';
import { applyDesktopBoundaryToDocument } from '@/platform/desktop-boundary';
import { installFakeWebSocket } from '../fixtures/fake-websocket.ts';
import { stubFetch } from '../fixtures/fetch.ts';
import { authUser } from '../fixtures/users.ts';
import { stubMatchMedia } from '../helpers/match-media.ts';
import { renderWithApp } from '../helpers/render.ts';

afterEach(() => {
  vi.restoreAllMocks();
  applyDesktopBoundaryToDocument();
});

test('a signed-in phone opens the lobby while calls are down', async () => {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1'
  );
  installFakeWebSocket();
  stubMatchMedia();
  stubFetch({
    'GET /api/auth/me': { body: { ok: true, user: authUser() } },
    'GET /api/auth/rooms': { body: { ok: true, rooms: [] } },
    'GET /api/friends': { body: { ok: true, incomingRequestCount: 0, friends: [] } },
    'GET /api/friends/requests': { body: { ok: true, incoming: [], outgoing: [] } },
    'GET /api/call-rings': { status: 503, body: { ok: false, error: 'down', code: 'unavailable' } }
  });
  await renderWithApp(HomeRoute);
  expect(await screen.findByRole('main', { name: 'Главная VoiceRoom' }, { timeout: 5000 })).toBeTruthy();
  expect(screen.queryByText('Голосовая комната прямо в браузере')).toBeNull();
});
