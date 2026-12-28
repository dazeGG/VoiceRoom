// The signed-in home: the lobby with its profile card host. The host once read
// the lobby's context from above the lobby and took the whole page down.

import { fireEvent, screen, within } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { beforeAll, expect, onTestFinished, test, vi } from 'vitest';
import { useProfileCardUiStore } from '@/entities/profile-card/profile-card-ui.store';
import HomePage from '@/features/home/HomePage.vue';
import { createRouter, createWebHistory, RouterView } from 'vue-router';
import { createPinia, setActivePinia } from 'pinia';
import { render } from '@testing-library/vue';
import { APP_HOME } from '@/shared/app-home';
import { initialRoomEntryReason } from '@/platform/open-in-app';
import { AUTH_INVALIDATION_KEY } from '@/features/auth/session.store';
import { stubFetch } from '../fixtures/fetch';
import { installFakeWebSocket } from '../fixtures/fake-websocket';
import { authUser } from '../fixtures/users';
import { stubMatchMedia } from '../helpers/match-media';
import { renderWithApp } from '../helpers/render';

// The lobby is a chunk the page loads on demand; compiling it here keeps that
// one-off cost out of the wait for the lobby to render.
beforeAll(async () => {
  for (const [name, open] of [
    ['showModal', true],
    ['close', false]
  ] as const) {
    if (name in HTMLDialogElement.prototype) continue;
    Object.defineProperty(HTMLDialogElement.prototype, name, {
      configurable: true,
      value(this: HTMLDialogElement) {
        this.open = open;
      }
    });
  }
  await import('@/features/home/LobbyPage.vue');
}, 30_000);

test('a signed-in visit renders the lobby, and a profile card opens there', async () => {
  const errors: unknown[] = [];
  const onError = (event: PromiseRejectionEvent | ErrorEvent) => {
    const failure: { reason?: unknown; error?: unknown } = event;
    errors.push('reason' in event ? failure.reason : failure.error);
  };
  window.addEventListener('unhandledrejection', onError);
  window.addEventListener('error', onError);
  installFakeWebSocket();
  stubMatchMedia();
  const user = authUser({ id: 'ada', login: 'ada', displayName: 'Ада' });
  stubFetch({
    'GET /api/auth/me': { body: { ok: true, user } },
    'GET /api/auth/rooms': { body: { ok: true, rooms: [] } },
    'GET /api/friends': {
      body: {
        ok: true,
        incomingRequestCount: 0,
        friends: [
          {
            user: authUser({ id: 'bob', login: 'bob', displayName: 'Боб' }),
            online: true,
            friendsSince: 1,
            lastMessage: null,
            unreadCount: 0
          }
        ]
      }
    },
    'GET /api/friends/requests': { body: { ok: true, incoming: [], outgoing: [] } }
  });

  const { pinia } = await renderWithApp(HomePage);
  expect(await screen.findByRole('button', { name: 'Создать комнату' }, { timeout: 5000 })).toBeTruthy();

  const anchor = document.createElement('button');
  document.body.append(anchor);
  useProfileCardUiStore(pinia).openProfileCardFor(
    {
      userId: 'bob',
      name: 'Боб',
      login: 'bob',
      avatarUrl: null,
      avatarColorKey: 'blue',
      avatarAccent: null,
      presence: 'online'
    },
    anchor
  );
  expect(await screen.findByRole('dialog', { name: 'Профиль Боб' })).toBeTruthy();

  await vi.waitFor(() => expect(errors).toEqual([]));
  window.removeEventListener('unhandledrejection', onError);
  window.removeEventListener('error', onError);
});

test('the landing offers the desktop app in a browser', async () => {
  installFakeWebSocket();
  stubMatchMedia();
  stubFetch({ 'GET /api/auth/me': { body: { ok: true, user: null } } });

  await renderWithApp(HomePage);

  expect(await screen.findByRole('region', { name: 'Десктоп-приложение' }, { timeout: 5000 })).toBeTruthy();
});

test.each([false, true])('a signed-in site arrival uses the right button after dismissing: %s', async (dismiss) => {
  installFakeWebSocket();
  stubMatchMedia();
  const account = authUser({ id: 'ada', login: 'ada', displayName: 'Ада' });
  const { calls } = stubFetch({
    'GET /api/auth/me': { body: { ok: true, user: account } },
    'GET /api/auth/rooms': { body: { ok: true, rooms: [] } },
    'GET /api/pow-challenge': { body: { ok: true, required: false } },
    'POST /api/rooms': { status: 503 }
  });
  await renderWithApp(HomePage, { props: { startRoom: true } });
  const findDialog = () => screen.findByRole('dialog', { name: 'Новая комната' }, { timeout: 5000 });
  let dialog = await findDialog();
  if (dismiss) {
    await userEvent.click(within(dialog).getByRole('button', { name: 'Отмена' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Создать комнату' }));
    dialog = await findDialog();
  }
  const name = within(dialog).getByRole('textbox', { name: 'Название' });
  await fireEvent.update(name, 'Test room');
  await userEvent.click(within(dialog).getByRole('button', { name: 'Создать комнату' }));
  await vi.waitFor(() =>
    expect(calls.find(({ url }) => url === '/api/rooms')?.body).toMatchObject({
      button: dismiss ? 'lobby' : 'site_cta',
      isStatic: true
    })
  );
});

test('failed cross-tab verification renders a working retry instead of an endless loader', async () => {
  installFakeWebSocket();
  stubMatchMedia();
  stubFetch({ 'GET /api/auth/me': { body: { ok: true, user: null } } });
  await renderWithApp(HomePage);
  await screen.findByRole('region', { name: 'Десктоп-приложение' }, { timeout: 5000 });
  stubFetch({ 'GET /api/auth/me': { status: 503 } });
  window.dispatchEvent(new StorageEvent('storage', { key: AUTH_INVALIDATION_KEY, newValue: 'retry' }));
  expect(await screen.findByRole('heading', { name: 'Не удалось проверить аккаунт' })).toBeTruthy();
  stubFetch({ 'GET /api/auth/me': { body: { ok: true, user: null } } });
  await userEvent.click(screen.getByRole('button', { name: 'Повторить' }));
  expect(await screen.findByRole('region', { name: 'Десктоп-приложение' }, { timeout: 5000 })).toBeTruthy();
  expect(screen.queryByRole('heading', { name: 'Не удалось проверить аккаунт' })).toBeNull();
});

test('the landing inside the desktop app does not offer to download it', async () => {
  installFakeWebSocket();
  stubMatchMedia();
  stubFetch({ 'GET /api/auth/me': { body: { ok: true, user: null } } });
  window.voiceRoomRuntime = { isDesktop: true, platform: 'win32' };

  try {
    await renderWithApp(HomePage);

    expect(await screen.findByRole('button', { name: 'Создать комнату' }, { timeout: 5000 })).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Десктоп-приложение' })).toBeNull();
  } finally {
    delete window.voiceRoomRuntime;
  }
});

test('a guest on the landing opens the sign-in from the header in place', async () => {
  installFakeWebSocket();
  stubMatchMedia();
  stubFetch({ 'GET /api/auth/me': { body: { ok: true, user: null } } });

  const { router } = await renderWithApp(HomePage);
  await userEvent.click(await screen.findByRole('link', { name: 'Войти' }, { timeout: 5000 }));

  expect(await screen.findByRole('dialog', { name: 'Вход' })).toBeTruthy();
  expect(router.currentRoute.value.fullPath).toBe('/app?auth=login');
});

test('after a direct room visit and back, a room code makes a marked router entry', async () => {
  installFakeWebSocket();
  stubMatchMedia();
  stubFetch({ 'GET /api/auth/me': { body: { ok: true, user: null } } });
  const originalUrl = window.location.href;
  const browserHistory: { readonly state: unknown } = window.history;
  const originalState = browserHistory.state;
  window.history.replaceState(null, '', APP_HOME);
  const history = createWebHistory();
  onTestFinished(() => {
    history.destroy();
    window.history.replaceState(originalState, '', originalUrl);
  });
  const router = createRouter({
    history,
    routes: [
      { path: APP_HOME, component: HomePage },
      { path: '/:pathMatch(.*)*', component: { render: () => null } }
    ]
  });
  const pinia = createPinia();
  setActivePinia(pinia);
  await router.push(APP_HOME);
  await router.push('/r/direct');
  expect(initialRoomEntryReason()).toBe('link');
  render(RouterView, { global: { plugins: [pinia, router] } });
  router.back();

  const code = await screen.findByRole('searchbox', { name: 'Код комнаты' });
  await userEvent.type(code, 'another-room');
  await userEvent.click(screen.getByRole('button', { name: 'Войти' }));
  await vi.waitFor(() => expect(router.currentRoute.value.path).toBe('/r/another-room'));
  expect(initialRoomEntryReason()).toBe('join');
  router.back();
  expect(await screen.findByRole('searchbox', { name: 'Код комнаты' })).toBeTruthy();
});
