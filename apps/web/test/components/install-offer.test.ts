// A phone is offered the app after a first message or call: the home screen steps
// in an iPhone tab, the browser's own dialog where it has one. One refusal ends
// the offer, and the permission prompt does not go ahead of it.

import { screen } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { effectScope, nextTick, ref } from 'vue';
import { createPinia, setActivePinia } from 'pinia';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { useCallFeedbackStore } from '@/features/call-feedback/call-feedback.store';
import PushPromptDialog from '@/features/home/components/PushPromptDialog.vue';
import NotificationSettings from '@/features/home/components/settings/NotificationSettings.vue';
import { usePushNotificationsStore } from '@/features/home/model/push-notifications.store';
import { useAccountPrompts } from '@/features/home/model/use-account-prompts';
import { createWebCallPorts } from '@/features/room/adapters/web-call-ports';
import LeaveScreen from '@/features/room/components/LeaveScreen.vue';
import { useLeaveScreenStore } from '@/features/room/leave-screen.store';
import { applyDesktopBoundaryToDocument } from '@/platform/desktop-boundary';
import { canInstallApp, captureInstallPrompt, installApp } from '@/platform/install-prompt';
import { Outbox } from '@/shared/chat/outbox';
import { installEarned, markInstallEarned } from '@/shared/install-offer';
import { stubFetch } from '../fixtures/fetch.ts';
import { authUser } from '../fixtures/users.ts';
import { stubMatchMedia } from '../helpers/match-media.ts';
import { renderWithApp } from '../helpers/render.ts';

const IPHONE =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1';
const ANDROID = 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 Chrome/146.0 Mobile Safari/537.36';
const WINDOWS = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/146.0 Safari/537.36';
const LEGACY_KEY = 'voiceroom.push-prompt-snoozed-at';
const WEEK = 7 * 24 * 60 * 60 * 1000;
const TITLE = 'Установите VoiceRoom на телефон';

let stopCapture = (): void => {};

function useDevice(userAgent: string): void {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(userAgent);
  applyDesktopBoundaryToDocument();
  stopCapture();
  stopCapture = captureInstallPrompt();
}

function browserOffersInstall(outcome: 'accepted' | 'dismissed' = 'accepted') {
  const prompt = vi.fn(async () => {});
  const event = Object.assign(new Event('beforeinstallprompt', { cancelable: true }), {
    prompt,
    userChoice: Promise.resolve({ outcome })
  });
  window.dispatchEvent(event);
  return { event, prompt };
}

/** The lobby's prompts on a phone whose push state has loaded. */
async function lobby(push: { needsHomeScreen?: boolean; supported?: boolean }, voiceActive = () => false) {
  const pinia = createPinia();
  setActivePinia(pinia);
  const scope = effectScope();
  const prompts = scope.run(() =>
    useAccountPrompts({
      user: () => authUser({ hasUsedDesktopApp: true }),
      voiceActive,
      lobbyDialogOpen: () => false,
      onToast: vi.fn()
    })
  );
  if (!prompts) throw new Error('the prompts were not created');
  prompts.start();
  usePushNotificationsStore().$patch({ loaded: true, serverEnabled: true, ...push });
  await nextTick();
  return { prompts, pinia, stop: () => scope.stop() };
}

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem('voiceroom.eventSeen.new-year-2027', '1');
  stubMatchMedia();
  vi.stubGlobal('Notification', { permission: 'default', requestPermission: vi.fn(async () => 'default') });
  stubFetch({});
});
afterEach(() => {
  stopCapture();
  stopCapture = () => {};
  vi.useRealTimers();
  vi.restoreAllMocks();
  applyDesktopBoundaryToDocument();
});

test('an iPhone tab is offered the steps once a first message has been sent', async () => {
  useDevice(IPHONE);
  const { prompts, stop } = await lobby({ needsHomeScreen: true });
  expect(prompts.pushPrompt.value).toBeNull();

  const failing = new Outbox<{ text: string }, { id: string }>({
    deliver: () => Promise.reject(new Error('offline')),
    onSent: () => {}
  });
  failing.enqueue({ text: 'привет' });
  await vi.waitFor(() => expect(failing.items[0]?.state).toBe('failed'));
  expect(prompts.pushPrompt.value).toBeNull();

  new Outbox<{ text: string }, { id: string }>({
    deliver: async () => ({ id: 'm1' }),
    onSent: () => {}
  }).enqueue({ text: 'привет' });
  await vi.waitFor(() => expect(prompts.pushPrompt.value).toBe('install'));
  stop();
});

test('signed in on an iPhone, the steps warn about signing in once more', async () => {
  await renderWithApp(PushPromptDialog, { props: { kind: 'install' } });
  expect(screen.getByRole('dialog', { name: TITLE }).textContent).toContain('В приложении нужно будет войти ещё раз.');
});

test('the event caught before the lobby mounts is offered after a call ends, ahead of the permission', async () => {
  useDevice(ANDROID);
  const { event } = browserOffersInstall();
  expect(event.defaultPrevented).toBe(true);

  const { prompts, pinia, stop } = await lobby({ supported: true });
  expect(prompts.pushPrompt.value).toBeNull();

  const { host } = createWebCallPorts(pinia);
  host.setCallActive(false);
  expect(installEarned()).toBe(false);
  host.setCallActive(true);
  host.setCallActive(false);
  await nextTick();
  expect(prompts.pushPrompt.value).toBe('native-install');
  stop();
});

test('a closed install offer never returns, and the permission prompt then works as before', async () => {
  useDevice(ANDROID);
  browserOffersInstall();
  markInstallEarned();
  const first = await lobby({ supported: true });
  expect(first.prompts.pushPrompt.value).toBe('native-install');
  first.prompts.closePushPrompt();
  // Not one prompt on the heels of another.
  first.prompts.settingsOpen.value = true;
  await nextTick();
  first.prompts.settingsOpen.value = false;
  await nextTick();
  expect(first.prompts.pushPrompt.value).toBeNull();
  first.stop();

  vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 10 * WEEK);
  const next = await lobby({ supported: true });
  expect(next.prompts.pushPrompt.value).toBe('permission');
  next.prompts.closePushPrompt();
  next.stop();

  const snoozed = await lobby({ supported: true });
  expect(snoozed.prompts.pushPrompt.value).toBeNull();
  snoozed.stop();
});

test('the old shared snooze ends the offer on iPhone and delays it a week on Android', async () => {
  localStorage.setItem(LEGACY_KEY, String(Date.now() - 2 * WEEK));
  useDevice(IPHONE);
  markInstallEarned();
  const iphone = await lobby({ needsHomeScreen: true });
  expect(iphone.prompts.pushPrompt.value).toBeNull();
  iphone.stop();

  useDevice(ANDROID);
  browserOffersInstall();
  const stale = await lobby({ supported: true });
  expect(stale.prompts.pushPrompt.value).toBe('native-install');
  stale.stop();

  localStorage.setItem(LEGACY_KEY, String(Date.now()));
  const fresh = await lobby({ supported: true });
  expect(fresh.prompts.pushPrompt.value).toBeNull();
  fresh.stop();
});

test('nothing is offered in the installed app, after installing, or in a desktop browser', async () => {
  markInstallEarned();

  useDevice(WINDOWS);
  expect(browserOffersInstall().event.defaultPrevented).toBe(false);
  expect(canInstallApp()).toBe(false);

  useDevice(ANDROID);
  browserOffersInstall();
  expect(canInstallApp()).toBe(true);
  window.dispatchEvent(new Event('appinstalled'));
  expect(canInstallApp()).toBe(false);
  // The app's own first launch asks for notifications, not this tab.
  const tab = await lobby({ supported: true });
  expect(tab.prompts.pushPrompt.value).toBeNull();
  tab.stop();

  stubMatchMedia(['(display-mode: standalone)']);
  useDevice(ANDROID);
  browserOffersInstall();
  expect(canInstallApp()).toBe(false);
  const app = await lobby({ supported: true });
  expect(app.prompts.pushPrompt.value).toBe('permission');
  app.stop();
});

test('the permission prompt waits while the browser may still offer installation', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('onbeforeinstallprompt', null);
  useDevice(ANDROID);
  const { prompts, stop } = await lobby({ supported: true });
  expect(prompts.pushPrompt.value).toBeNull();
  await vi.advanceTimersByTimeAsync(5000);
  expect(prompts.pushPrompt.value).toBe('permission');
  stop();
});

test('the offer leaves the screen to a call and to the question about it', async () => {
  useDevice(ANDROID);
  browserOffersInstall();
  markInstallEarned();
  const inCall = ref(false);
  const { prompts, pinia, stop } = await lobby({ supported: true }, () => inCall.value);
  expect(prompts.pushPrompt.value).toBe('native-install');

  inCall.value = true;
  await nextTick();
  expect(prompts.pushPrompt.value).toBeNull();

  const feedback = useCallFeedbackStore(pinia);
  feedback.call = { roomId: 'kitchen', durationS: 120, peers: 1, platform: 'mobile', quality: null };
  inCall.value = false;
  await nextTick();
  expect(prompts.pushPrompt.value).toBeNull();

  feedback.call = null;
  await nextTick();
  expect(prompts.pushPrompt.value).toBe('native-install');
  stop();
});

test('nothing is offered when the browser blocks storage', async () => {
  useDevice(ANDROID);
  browserOffersInstall();
  vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
    throw new Error('blocked');
  });
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw new Error('blocked');
  });
  markInstallEarned();
  expect(installEarned()).toBe(false);
});

test('«Установить» opens the browser dialog, which works once', async () => {
  useDevice(ANDROID);
  const { prompt } = browserOffersInstall('dismissed');
  const onClose = vi.fn();
  await renderWithApp(PushPromptDialog, { props: { kind: 'native-install', onClose } });
  expect(screen.queryByRole('list')).toBeNull();
  expect(screen.getByRole('dialog').textContent).not.toContain('войти');

  await userEvent.click(screen.getByRole('button', { name: 'Установить' }));
  await vi.waitFor(() => expect(onClose).toHaveBeenCalledOnce());
  expect(await installApp()).toBe('unavailable');
  expect(prompt).toHaveBeenCalledOnce();
});

test('phone settings keep the install entry after the offer was declined', async () => {
  useDevice(ANDROID);
  localStorage.setItem('voiceroom.install-declined', '1');
  const { prompt } = browserOffersInstall();
  await renderWithApp(NotificationSettings, {
    props: {
      phone: true,
      users: [],
      rooms: [],
      support: {
        desktopApp: false,
        mac: false,
        globalHotkeys: false,
        autostart: false,
        overlay: false,
        diagnostics: false
      }
    }
  });
  await userEvent.click(screen.getByRole('button', { name: 'Установить' }));
  expect(prompt).toHaveBeenCalledOnce();
  await vi.waitFor(() => expect(screen.queryByRole('button', { name: 'Установить' })).toBeNull());
});

test('an iPhone guest creating an account after a call gets the steps first, once', async () => {
  useDevice(IPHONE);
  const view = await renderWithApp(LeaveScreen);
  useLeaveScreenStore(view.pinia).openLeaveScreen({ roomId: 'kitchen', isStatic: false, guest: true });
  await nextTick();

  await userEvent.click(screen.getByRole('button', { name: 'Создать аккаунт' }));
  const steps = await screen.findByRole('dialog', { name: TITLE });
  expect(steps.textContent).toContain('Войти нужно будет один раз');
  await userEvent.click(screen.getByRole('button', { name: 'Продолжить в браузере' }));
  await screen.findByRole('dialog', { name: 'Создать аккаунт' });

  await userEvent.keyboard('{Escape}');
  await vi.waitFor(() => expect(screen.queryByRole('dialog', { name: 'Создать аккаунт' })).toBeNull());
  await userEvent.click(screen.getByRole('button', { name: 'Создать аккаунт' }));
  await screen.findByRole('dialog', { name: 'Создать аккаунт' });
  expect(screen.queryByRole('dialog', { name: TITLE })).toBeNull();
});
