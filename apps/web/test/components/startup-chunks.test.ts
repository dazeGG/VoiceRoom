import { fireEvent, screen } from '@testing-library/vue';
import { defineComponent, h, ref } from 'vue';
import { expect, test, vi } from 'vitest';
import LobbyAccountDialogs from '@/features/home/components/LobbyAccountDialogs.vue';
import { useAccountPrompts } from '@/features/home/model/use-account-prompts';
import * as idle from '@/shared/utils/idle';
import HomePage from '@/features/home/HomePage.vue';
import RoomRoute from '@/pages/RoomRoute.vue';
import { useSessionStore } from '@/features/auth/session.store';
import { authUser } from '../fixtures/users';
import { stubFetch } from '../fixtures/fetch';
import { stubMatchMedia } from '../helpers/match-media';
import { renderWithApp } from '../helpers/render';

const lobby = vi.hoisted(() => Promise.withResolvers<void>());
const settings = vi.hoisted(() => Promise.withResolvers<void>());
const lobbySettingsLoaded = vi.hoisted(() => vi.fn());

vi.mock('@/features/home/components/SettingsModal.vue', () => {
  lobbySettingsLoaded();
  return { default: defineComponent(() => () => h('p', 'Test lobby settings')) };
});

vi.mock('@/features/home/LobbyPage.vue', async () => {
  await lobby.promise;
  return { default: defineComponent(() => () => h('h1', 'Test lobby')) };
});

vi.mock('@/features/room/RoomPage.vue', () => ({
  default: defineComponent((_props, { slots }) => {
    const open = ref(false);
    return () => [
      h('h1', 'Test call'),
      h('button', { onClick: () => (open.value = true) }, 'Settings'),
      slots.callSettings?.({ open: open.value, close: () => (open.value = false) })
    ];
  })
}));

vi.mock('@/features/home/components/settings/GuestCallSettings.vue', async () => {
  await settings.promise;
  return { default: defineComponent(() => () => h('p', 'Test settings')) };
});

test('the session waiting card remains mounted while a confirmed account waits for the lobby', async () => {
  stubMatchMedia();
  const response = Promise.withResolvers<Response>();
  vi.stubGlobal(
    'fetch',
    vi.fn(() => response.promise)
  );
  const { pinia } = await renderWithApp(HomePage);
  const card = screen.getByRole('main', { name: 'Загрузка аккаунта' });
  const user = authUser({ id: 'ada', login: 'ada' });
  response.resolve(Response.json({ ok: true, user }));

  await vi.waitFor(() => expect(useSessionStore(pinia).user?.id).toBe('ada'));
  expect(screen.getByRole('main', { name: 'Загрузка аккаунта' })).toBe(card);
  expect(screen.queryByRole('main', { name: 'Загрузка страницы' })).toBeNull();

  lobby.resolve();
  expect(await screen.findByRole('heading', { name: 'Test lobby' })).toBeTruthy();
});

test('an active call stays visible while guest settings are loading', async () => {
  stubMatchMedia();
  stubFetch({ 'GET /api/auth/me': { body: { ok: true, user: null } } });
  await renderWithApp(RoomRoute, { props: { roomId: 'room-1' }, route: '/r/room-1' });
  await fireEvent.click(await screen.findByRole('button', { name: 'Settings' }));
  expect(screen.getByRole('heading', { name: 'Test call' })).toBeTruthy();
  expect(screen.queryByRole('main', { name: 'Загрузка страницы' })).toBeNull();

  settings.resolve();
  expect(await screen.findByText('Test settings')).toBeTruthy();
});

test('lobby settings download on idle and render on the first click', async () => {
  stubMatchMedia();
  stubFetch({});
  let runIdle = () => {};
  const schedule = vi.spyOn(idle, 'whenIdle').mockImplementation((task) => {
    runIdle = task;
    return () => {};
  });
  const user = authUser({ id: 'ada', login: 'ada' });
  const Host = defineComponent(() => {
    const prompts = useAccountPrompts({
      user: () => user,
      voiceActive: () => false,
      lobbyDialogOpen: () => false,
      onToast: () => {}
    });
    return () => [
      h('button', { onClick: () => prompts.openSettings() }, 'Open settings'),
      h(LobbyAccountDialogs, { prompts, user, notificationUsers: [], notificationRooms: [], loggingOut: false })
    ];
  });
  try {
    await renderWithApp(Host);
    expect(lobbySettingsLoaded).not.toHaveBeenCalled();
    runIdle();
    await vi.dynamicImportSettled();
    expect(lobbySettingsLoaded).toHaveBeenCalledOnce();
    expect(screen.queryByText('Test lobby settings')).toBeNull();

    await fireEvent.click(screen.getByRole('button', { name: 'Open settings' }));
    expect(screen.getByText('Test lobby settings')).toBeTruthy();
  } finally {
    schedule.mockRestore();
  }
});
