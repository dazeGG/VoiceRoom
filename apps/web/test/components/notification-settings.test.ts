// The notifications tab asks for the browser's permission only when its switch
// is pressed, stays quiet when that works, and reports why when it does not.

import PhoneNotificationSettings from '@/features/home/components/phone/settings/PhoneNotificationSettings.vue';
import { notificationPreferences } from '../fixtures/users';
import { fireEvent, screen } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import type { Pinia } from 'pinia';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import NotificationSettings from '@/features/home/components/settings/NotificationSettings.vue';
import { usePushNotificationsStore } from '@/features/home/model/push-notifications.store';
import type { SettingsSupport } from '@/features/home/model/settings-support';
import { useNotificationPreferencesStore } from '@/shared/notifications/preferences.store';
import { stubFetch } from '../fixtures/fetch.ts';
import { stubMatchMedia } from '../helpers/match-media.ts';
import { renderWithApp } from '../helpers/render.ts';

const browserTab: SettingsSupport = {
  desktopApp: false,
  mac: false,
  globalHotkeys: false,
  autostart: false,
  overlay: false,
  diagnostics: false
};

function stubNotification(answer: NotificationPermission) {
  const requestPermission = vi.fn(async () => {
    FakeNotification.permission = answer;
    return answer;
  });
  class FakeNotification {
    static permission: NotificationPermission = 'default';
    static requestPermission = requestPermission;
  }
  vi.stubGlobal('Notification', FakeNotification);
  return requestPermission;
}

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  vi.restoreAllMocks();
  Reflect.deleteProperty(navigator, 'serviceWorker');
});

function stubPushBrowser() {
  const subscription = {
    endpoint: 'https://push.example/subscription',
    toJSON: () => ({ endpoint: 'https://push.example/subscription' })
  };
  const pushManager = {
    getSubscription: vi.fn(async () => null),
    subscribe: vi.fn(async () => subscription)
  };
  Object.defineProperty(navigator, 'serviceWorker', {
    configurable: true,
    value: { register: vi.fn(async () => ({ pushManager })) }
  });
  vi.stubGlobal('PushManager', class {});
  return pushManager;
}

async function renderTab(setup: (pinia: Pinia) => Promise<void> = async () => {}, support = browserTab) {
  const onToast = vi.fn();
  const { pinia } = await renderWithApp(NotificationSettings, {
    props: { support, users: [], rooms: [], onToast }
  });
  useNotificationPreferencesStore(pinia).syncNotificationPermission();
  await setup(pinia);
  return onToast;
}

test('permission is asked only when the switch is pressed, and a grant turns it on quietly', async () => {
  stubFetch({
    'GET /api/push/config': { body: { enabled: true, vapidPublicKey: 'BAAA' } },
    'POST /api/push/subscriptions': { body: { ok: true } }
  });
  const pushManager = stubPushBrowser();
  const requestPermission = stubNotification('granted');
  const onToast = await renderTab((pinia) => usePushNotificationsStore(pinia).syncPushNotificationState('user'));

  const toggle = await screen.findByRole('switch', { name: 'Push этого браузера' });
  const privateText = screen.getByRole('switch', { name: 'Приватный текст уведомлений' });
  expect(toggle.getAttribute('aria-checked')).toBe('false');
  expect(screen.getByText('Сообщения и звонки приходят, даже когда вкладка закрыта.')).toBeTruthy();
  expect(privateText).toHaveProperty('disabled', true);
  expect(requestPermission).not.toHaveBeenCalled();

  await userEvent.click(toggle);
  expect(requestPermission).toHaveBeenCalledOnce();
  expect(pushManager.subscribe).toHaveBeenCalledOnce();
  await vi.waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('true'));
  expect(privateText).toHaveProperty('disabled', false);
  expect(onToast).not.toHaveBeenCalled();
});

test('a refused foreground notification permission says where to change it', async () => {
  stubFetch({ 'GET /api/blocks': { body: { ok: true, blocked: [], users: [] } } });
  stubNotification('denied');
  const onToast = await renderTab(undefined, { ...browserTab, desktopApp: true });

  await userEvent.click(screen.getByRole('switch', { name: 'Уведомления приложения' }));
  await vi.waitFor(() => expect(onToast).toHaveBeenCalledWith('Разрешите уведомления в настройках браузера'));
});

test('a server without push hides both delivery settings and keeps the notification targets', async () => {
  const { calls } = stubFetch({ 'GET /api/push/config': { body: { enabled: false, vapidPublicKey: '' } } });
  stubPushBrowser();
  const requestPermission = stubNotification('granted');
  const onToast = await renderTab((pinia) => usePushNotificationsStore(pinia).syncPushNotificationState('user'));

  expect(calls.some(({ url }) => url === '/api/push/config')).toBe(true);
  expect(screen.queryByRole('switch', { name: 'Push этого браузера' })).toBeNull();
  expect(screen.queryByRole('switch', { name: 'Приватный текст уведомлений' })).toBeNull();
  expect(screen.getByRole('region', { name: 'Пользователи' })).toBeTruthy();
  expect(screen.getByRole('region', { name: 'Комнаты' })).toBeTruthy();
  expect(requestPermission).not.toHaveBeenCalled();
  expect(onToast).not.toHaveBeenCalled();
});

for (const enabled of [true, false]) {
  test(`an iPhone browser tab ${enabled ? 'explains how to get push' : 'stays quiet when the server has no push'}`, async () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(
      'Mozilla/5.0 (iPhone; CPU iPhone OS 17_6 like Mac OS X) AppleWebKit/605.1.15 Version/17.6 Mobile/15E148 Safari/604.1'
    );
    stubMatchMedia();
    stubFetch({ 'GET /api/push/config': { body: { enabled, vapidPublicKey: enabled ? 'BAAA' : '' } } });
    await renderTab((pinia) => usePushNotificationsStore(pinia).syncPushNotificationState('user'));

    expect(Boolean(screen.queryByText('Уведомления на iPhone и iPad'))).toBe(enabled);
    expect(screen.queryByRole('switch', { name: 'Push этого браузера' })).toBeNull();
  });
}

test('the phone toggle exposes the inverse of notification privacy', async () => {
  const { calls } = stubFetch({
    'GET /api/push/config': { body: { enabled: true, vapidPublicKey: 'BAAA' } },
    'POST /api/push/subscriptions': { body: { ok: true } },
    'PUT /api/notifications/privacy': {
      body: { ok: true, preferences: notificationPreferences({ privateNotifications: true }) }
    }
  });
  stubPushBrowser();
  stubNotification('granted');
  const { pinia } = await renderWithApp(PhoneNotificationSettings, { props: { users: [], rooms: [] } });
  useNotificationPreferencesStore(pinia).prepareNotificationPreferences('user', false);
  await usePushNotificationsStore(pinia).syncPushNotificationState('user');
  const delivery = await screen.findByRole('switch', { name: 'Уведомления на этом телефоне' });
  await userEvent.click(delivery);
  await vi.waitFor(() => expect(delivery.getAttribute('aria-checked')).toBe('true'));
  const text = screen.getByRole('switch', { name: 'Показывать текст сообщений' });
  expect(text.getAttribute('aria-checked')).toBe('true');
  await userEvent.click(text);
  await vi.waitFor(() =>
    expect(calls).toContainEqual({
      method: 'PUT',
      url: '/api/notifications/privacy',
      body: { privateNotifications: true }
    })
  );
  await vi.waitFor(() => expect(text.getAttribute('aria-checked')).toBe('false'));
});

test('the phone explains a denied permission and offers the Home Screen instructions on iPhone', async () => {
  vi.stubGlobal(
    'Notification',
    class {
      static permission = 'denied';
    }
  );
  const denied = await renderWithApp(PhoneNotificationSettings, { props: { users: [], rooms: [] } });
  expect(await screen.findByText('Уведомления запрещены браузером')).toBeTruthy();
  denied.unmount();

  stubNotification('granted');
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(
    'Mozilla/5.0 (iPhone; CPU iPhone OS 17_6 like Mac OS X) AppleWebKit/605.1.15 Version/17.6 Mobile/15E148 Safari/604.1'
  );
  stubMatchMedia();
  stubFetch({ 'GET /api/push/config': { body: { enabled: true, vapidPublicKey: 'BAAA' } } });
  const iphone = await renderWithApp(PhoneNotificationSettings, { props: { users: [], rooms: [] } });
  await usePushNotificationsStore(iphone.pinia).syncPushNotificationState('user');
  expect(await screen.findByText('Уведомления на iPhone и iPad')).toBeTruthy();
});

test('denying the phone permission replaces the delivery toggle with help', async () => {
  stubFetch({ 'GET /api/push/config': { body: { enabled: true, vapidPublicKey: 'BAAA' } } });
  stubPushBrowser();
  stubNotification('denied');
  const { pinia } = await renderWithApp(PhoneNotificationSettings, { props: { users: [], rooms: [] } });
  await usePushNotificationsStore(pinia).syncPushNotificationState('user');

  await userEvent.click(await screen.findByRole('switch', { name: 'Уведомления на этом телефоне' }));
  expect(await screen.findByText('Уведомления запрещены браузером')).toBeTruthy();
  expect(screen.queryByRole('switch', { name: 'Уведомления на этом телефоне' })).toBeNull();
});

test('a dismissed request leaves the switch off without an error, and says to answer it while open', async () => {
  stubFetch({ 'GET /api/push/config': { body: { enabled: true, vapidPublicKey: 'BAAA' } } });
  stubPushBrowser();
  let answer: (permission: NotificationPermission) => void = () => {};
  vi.stubGlobal(
    'Notification',
    class {
      static permission: NotificationPermission = 'default';
      static requestPermission = () => new Promise<NotificationPermission>((resolve) => (answer = resolve));
    }
  );
  const onToast = await renderTab((pinia) => usePushNotificationsStore(pinia).syncPushNotificationState('user'));

  const toggle = await screen.findByRole('switch', { name: 'Push этого браузера' });
  await userEvent.click(toggle);
  expect(await screen.findByText('Ответьте на запрос браузера')).toBeTruthy();
  answer('default');
  await vi.waitFor(() => expect(screen.queryByText('Ответьте на запрос браузера')).toBeNull());
  expect(toggle.getAttribute('aria-checked')).toBe('false');
  expect(toggle).toHaveProperty('disabled', false);
  expect(onToast).not.toHaveBeenCalled();
});

const ANDROID = 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 Chrome/146.0 Mobile Safari/537.36';

for (const [installed, where] of [
  [false, /значок слева от адреса сайта/],
  [true, /настройки телефона/]
] as const) {
  test(`a refused permission on Android says where to allow it ${installed ? 'for the installed app' : 'in a tab'}`, async () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(ANDROID);
    stubMatchMedia(installed ? ['(display-mode: standalone)'] : []);
    vi.stubGlobal(
      'Notification',
      class {
        static permission = 'denied';
      }
    );
    await renderWithApp(PhoneNotificationSettings, { props: { users: [], rooms: [] } });
    expect(await screen.findByText(where)).toBeTruthy();
  });
}

for (const source of ['focus', 'permission status'] as const) {
  test(`a permission given outside the page is noticed without a reload: ${source}`, async () => {
    let permission: NotificationPermission = 'denied';
    vi.stubGlobal(
      'Notification',
      class {
        static get permission() {
          return permission;
        }
      }
    );
    const status = new EventTarget();
    Object.defineProperty(navigator, 'permissions', { configurable: true, value: { query: async () => status } });
    await renderWithApp(PhoneNotificationSettings, { props: { users: [], rooms: [] } });
    expect(await screen.findByText('Уведомления запрещены браузером')).toBeTruthy();

    permission = 'granted';
    if (source === 'focus') await fireEvent(window, new Event('focus'));
    else status.dispatchEvent(new Event('change'));
    await vi.waitFor(() => expect(screen.queryByText('Уведомления запрещены браузером')).toBeNull());
    Reflect.deleteProperty(navigator, 'permissions');
  });
}
