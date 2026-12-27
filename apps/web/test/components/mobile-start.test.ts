import { screen, within } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import MobileStartScreen from '@/features/home/components/MobileStartScreen.vue';
import { useSessionStore } from '@/features/auth/session.store';
import { stubFetch } from '../fixtures/fetch';
import { authUser } from '../fixtures/users';
import { stubMatchMedia } from '../helpers/match-media';
import { stubWindow } from '../helpers/fresh-module';
import { renderWithApp } from '../helpers/render';

beforeEach(() => localStorage.clear());
afterEach(() => vi.restoreAllMocks());

test.each([false, true])('a phone starts a temporary room with site intent %s', async (startRoom) => {
  const { calls } = stubFetch({
    '/api/pow-challenge': { body: { ok: true, required: false } },
    'POST /api/rooms': {
      status: 201,
      body: {
        ok: true,
        roomId: 'tmp123',
        name: '',
        avatarUrl: null,
        createdAt: 1,
        isStatic: false,
        maxRooms: 10,
        maxRoomPeers: 25,
        owned: false
      }
    }
  });
  const location = { href: 'https://voiceroom.ru/' };
  stubWindow({ location });
  await renderWithApp(MobileStartScreen, { props: { startRoom } });
  if (!startRoom) await userEvent.click(screen.getByRole('button', { name: /Создать комнату/ }));
  await vi.waitFor(() => expect(location.href).toBe('/r/tmp123'));
  expect(calls.at(-1)?.body).toMatchObject({ isStatic: false, button: startRoom ? 'site_cta' : 'mobile_start' });
});

test('a failed create is reported and the button works again', async () => {
  stubFetch({
    '/api/pow-challenge': { body: { ok: true, required: false } },
    'POST /api/rooms': { status: 503, body: { ok: false, error: 'Room capacity is temporarily full' } }
  });
  const onToast = vi.fn();
  await renderWithApp(MobileStartScreen, { props: { onToast } });
  const button = screen.getByRole('button', { name: /Создать комнату/ });
  await userEvent.click(button);
  await vi.waitFor(() => expect(onToast).toHaveBeenCalledWith('Room capacity is temporarily full'));
  expect(button).toHaveProperty('disabled', false);
});

test('a guest signs in from the phone start screen', async () => {
  const user = authUser({ id: 'ada', login: 'ada' });
  const { calls } = stubFetch({
    'GET /api/auth/me': { body: { ok: true, user: null } },
    'POST /api/auth/login': { body: { ok: true, user } }
  });
  await renderWithApp(MobileStartScreen);
  await userEvent.click(screen.getByRole('button', { name: 'Войти' }));
  const dialog = within(await screen.findByRole('dialog', { name: 'Вход' }));
  await userEvent.type(dialog.getByLabelText('Логин'), 'ada');
  await userEvent.type(dialog.getByLabelText('Пароль'), 'correct horse');
  const submit = dialog.getByRole('button', { name: 'Войти' });
  await vi.waitFor(() => expect(submit).toHaveProperty('disabled', false));
  await userEvent.click(submit);
  await vi.waitFor(() => expect(useSessionStore().user?.id).toBe('ada'));
  expect(calls.some((call) => call.url === '/api/auth/login')).toBe(true);
  expect(screen.queryByRole('dialog')).toBeNull();
});

test('an iPhone tab offers to install before signing in, and continuing opens the form without asking again', async () => {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1'
  );
  stubMatchMedia();
  stubFetch({ 'GET /api/auth/me': { body: { ok: true, user: null } } });
  await renderWithApp(MobileStartScreen);

  // Closing the steps with the cross does not push the form on someone who went to install.
  await userEvent.click(screen.getByRole('button', { name: 'Войти' }));
  await screen.findByRole('dialog', { name: 'Установите VoiceRoom на телефон' });
  await userEvent.keyboard('{Escape}');
  await vi.waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

  await userEvent.click(screen.getByRole('button', { name: 'Войти' }));
  await userEvent.click(await screen.findByRole('button', { name: 'Продолжить в браузере' }));
  await screen.findByRole('dialog', { name: 'Вход' });
  await userEvent.keyboard('{Escape}');
  await vi.waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

  await userEvent.click(screen.getByRole('button', { name: 'Войти' }));
  expect(await screen.findByRole('dialog', { name: 'Вход' })).toBeTruthy();
});

test('the installed iPhone app goes straight to the sign-in form', async () => {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148'
  );
  stubMatchMedia(['(display-mode: standalone)']);
  stubFetch({ 'GET /api/auth/me': { body: { ok: true, user: null } } });
  await renderWithApp(MobileStartScreen);
  expect(screen.queryByRole('button', { name: 'Установить приложение' })).toBeNull();
  await userEvent.click(screen.getByRole('button', { name: 'Войти' }));
  expect(await screen.findByRole('dialog', { name: 'Вход' })).toBeTruthy();
});
