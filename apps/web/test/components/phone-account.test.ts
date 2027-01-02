import { fireEvent, screen, within } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { defineComponent, h } from 'vue';
import { afterEach, beforeEach, expect, test, vi, type Mock } from 'vitest';
import type { AuthUser } from '@/api/auth';
import { useSessionStore } from '@/features/auth/session.store';
import PhoneAbout from '@/features/home/components/phone/PhoneAbout.vue';
import PhoneMe from '@/features/home/components/phone/PhoneMe.vue';
import PhoneProfile from '@/features/home/components/phone/PhoneProfile.vue';
import PhoneSubScreen from '@/features/home/components/phone/PhoneSubScreen.vue';
import PhoneSettings from '@/features/home/components/phone/PhoneSettings.vue';
import { provideLobby } from '@/features/home/model/lobby-context';
import { useLobbyStore } from '@/features/home/model/lobby.store';
import { useLocaleStore } from '@/shared/i18n';
import { useNotificationPreferencesStore } from '@/shared/notifications/preferences.store';
import { installFakeWebSocket } from '../fixtures/fake-websocket';
import { stubFetch } from '../fixtures/fetch';
import { authUser, notificationPreferences } from '../fixtures/users';
import { stubMatchMedia } from '../helpers/match-media';
import { stubOverlayDom } from '../helpers/overlay-dom';
import { renderWithApp } from '../helpers/render';

beforeEach(() => {
  stubMatchMedia();
  stubOverlayDom();
  // No test here needs a server; without the fake a real socket may reach a local one.
  installFakeWebSocket();
});

afterEach(() => {
  localStorage.clear();
  document.documentElement.lang = 'ru';
});

test('the logout sheet cancels without logging out and confirms only from its own action', async () => {
  stubFetch({});
  const logout = vi.fn();
  const user = userEvent.setup();
  await renderWithApp(PhoneSettings, { props: { loggingOut: false, onLogout: logout } });
  const action = screen.getByRole('button', { name: 'Выйти из аккаунта' });
  await user.click(action);
  let sheet = within(await screen.findByRole('dialog', { name: 'Выйти из аккаунта?' }));
  expect(sheet.getByText('Чтобы вернуться, понадобятся логин и пароль.')).toBeTruthy();
  await user.click(sheet.getByRole('button', { name: 'Отмена' }));
  expect(logout).not.toHaveBeenCalled();
  await user.click(action);
  sheet = within(await screen.findByRole('dialog', { name: 'Выйти из аккаунта?' }));
  await user.click(sheet.getByRole('button', { name: 'Выйти' }));
  expect(logout).toHaveBeenCalledOnce();
});

test('profile saves a changed name through the account API and keeps the login read-only', async () => {
  const account = authUser();
  const { calls } = stubFetch({
    'POST /api/auth/profile': { body: { ok: true, user: authUser({ displayName: 'Анна' }) } }
  });
  const toast = vi.fn();
  const user = userEvent.setup();
  const { pinia } = await renderWithApp(PhoneProfile, { props: { user: account, onToast: toast } });
  const session = useSessionStore(pinia);
  session.setUser(account);
  const input = screen.getByRole('textbox', { name: 'Имя' });
  const save = screen.getByRole('button', { name: 'Сохранить' });
  expect(save).toHaveProperty('disabled', true);
  expect(screen.getByText('@anya')).toBeTruthy();
  await user.clear(input);
  expect(save).toHaveProperty('disabled', true);
  await user.type(input, 'VoiceRoom');
  expect(save).toHaveProperty('disabled', true);
  await user.clear(input);
  await user.type(input, 'Анна');
  await user.click(save);
  await vi.waitFor(() => expect(session.user?.displayName).toBe('Анна'));
  expect(calls).toContainEqual({ method: 'POST', url: '/api/auth/profile', body: { displayName: 'Анна' } });
  expect(toast).toHaveBeenCalledWith('Имя сохранено');
});

/** «Вы» with the lobby it reads from. */
function renderMe(props: { user?: AuthUser; recoveryCodesReminder?: boolean; [listener: `on${string}`]: Mock }) {
  return renderWithApp(
    defineComponent({
      setup() {
        provideLobby(useLobbyStore());
        return () =>
          h(PhoneMe, {
            user: authUser(),
            adminUrl: null,
            adminBadge: 0,
            unreadNotifications: 0,
            recoveryCodesReminder: false,
            ...props
          });
      }
    })
  );
}

test('the recovery reminder lays its buttons out as the callout actions, which keep them apart', async () => {
  stubFetch({});
  const snooze = vi.fn();
  await renderMe({ recoveryCodesReminder: true, onSnoozeRecoveryCodes: snooze });

  const create = screen.getByRole('button', { name: 'Создать коды' });
  const later = screen.getByRole('button', { name: 'Позже' });
  // The actions row is the part of the callout that spaces its buttons on the grid.
  expect(create.closest('.ui-callout__actions')).not.toBeNull();
  expect(later.closest('.ui-callout__actions')).toBe(create.closest('.ui-callout__actions'));
  await userEvent.click(later);
  expect(snooze).toHaveBeenCalledOnce();
});

test('the Me sheets update presence and language', async () => {
  const account = authUser();
  const toast = vi.fn();
  const { calls } = stubFetch({
    'GET /api/notifications/preferences': { body: { ok: true, preferences: notificationPreferences() } },
    'POST /api/presence/status': {
      body: { ok: true, preferences: notificationPreferences({ presenceStatus: 'away' }) }
    }
  });
  const page = await renderMe({ user: account, onToast: toast });
  await useNotificationPreferencesStore(page.pinia).loadNotificationPreferences(account.id);
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'В сети' }));
  const status = within(await screen.findByRole('dialog', { name: 'Статус' }));
  await user.click(status.getByRole('radio', { name: 'Отошёл' }));
  expect(await screen.findByRole('button', { name: 'Отошёл' })).toBeTruthy();
  expect(calls).toContainEqual({
    method: 'POST',
    url: '/api/presence/status',
    body: { status: 'away', automatic: false }
  });

  await user.click(screen.getByRole('button', { name: 'Язык Русский' }));
  const language = within(await screen.findByRole('dialog', { name: 'Язык' }));
  await user.click(language.getByRole('radio', { name: 'English' }));
  // The language switches once its catalogue has downloaded.
  expect(await screen.findByRole('button', { name: 'Language English' })).toBeTruthy();
  expect(useLocaleStore(page.pinia).current).toBe('en');
});

test('the About logo reveals the promo entry on the tenth press', async () => {
  stubFetch({});
  await renderWithApp(PhoneAbout, { props: { userId: authUser().id } });
  const logo = screen.getByRole('button', { name: 'VoiceRoom' });
  for (let press = 0; press < 9; press += 1) await fireEvent.click(logo);
  expect(screen.queryByRole('button', { name: 'Промокод' })).toBeNull();
  await fireEvent.click(logo);
  expect(screen.getByRole('button', { name: 'Промокод' })).toBeTruthy();
  expect(screen.getAllByRole('link')).toHaveLength(3);
});

test('the header button and a horizontal swipe from the edge both request one step back', async () => {
  const back = vi.fn();
  await renderWithApp(PhoneSubScreen, { props: { title: 'Внешний вид', onBack: back } });
  await userEvent.click(screen.getByRole('button', { name: 'Назад' }));
  expect(back).toHaveBeenCalledOnce();

  const surface = screen.getByRole('heading', { name: 'Внешний вид' });
  await fireEvent.touchStart(surface, { touches: [{ clientX: 12, clientY: 40, identifier: 1 }] });
  await fireEvent.touchEnd(surface, { changedTouches: [{ clientX: 100, clientY: 120, identifier: 1 }] });
  expect(back).toHaveBeenCalledOnce();

  await fireEvent.touchStart(surface, { touches: [{ clientX: 12, clientY: 40, identifier: 2 }] });
  await fireEvent.touchEnd(surface, { changedTouches: [{ clientX: 100, clientY: 48, identifier: 2 }] });
  expect(back).toHaveBeenCalledTimes(2);
});
