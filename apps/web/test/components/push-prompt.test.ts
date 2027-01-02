// A phone lobby offers what push still needs: the home screen on an iPhone
// browser tab, the permission where push already works.

import { fireEvent, screen } from '@testing-library/vue';
import { effectScope, nextTick } from 'vue';
import { createPinia, setActivePinia } from 'pinia';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import PushPromptDialog from '@/features/home/components/PushPromptDialog.vue';
import { usePushNotificationsStore } from '@/features/home/model/push-notifications.store';
import { useAccountPrompts } from '@/features/home/model/use-account-prompts';
import { applyDesktopBoundaryToDocument } from '@/platform/desktop-boundary';
import { markPasswordSignIn } from '@/shared/password-sign-in';
import { stubFetch } from '../fixtures/fetch.ts';
import { authUser } from '../fixtures/users.ts';
import { renderWithApp } from '../helpers/render.ts';

const IPHONE =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1';
const ANDROID = 'Mozilla/5.0 (Linux; Android 12) AppleWebKit/537.36 Chrome/146.0 Mobile Safari/537.36';
const WINDOWS = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/146.0 Safari/537.36';

function useDevice(userAgent: string): void {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(userAgent);
  applyDesktopBoundaryToDocument();
}

function stubPermission(permission: NotificationPermission, requested = permission): void {
  vi.stubGlobal('Notification', { permission, requestPermission: vi.fn(async () => requested) });
}

async function promptFor(state: { needsHomeScreen?: boolean; supported?: boolean; active?: boolean }) {
  setActivePinia(createPinia());
  const scope = effectScope();
  const prompts = scope.run(() =>
    useAccountPrompts({
      user: () => authUser({ hasUsedDesktopApp: true }),
      voiceActive: () => false,
      lobbyDialogOpen: () => false,
      onToast: vi.fn()
    })
  );
  if (!prompts) throw new Error('the prompts were not created');
  prompts.start();
  usePushNotificationsStore().$patch({ loaded: true, serverEnabled: true, ...state });
  await nextTick();
  return { prompts, stop: () => scope.stop() };
}

beforeEach(() => {
  // An ordinary day: on 1 January the New Year greeting goes before every prompt.
  vi.setSystemTime(new Date(2027, 1, 1, 12));
  localStorage.clear();
  localStorage.setItem('voiceroom.eventSeen.new-year-2027', '1');
  stubPermission('default');
  stubFetch({});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  applyDesktopBoundaryToDocument();
});

test('an iPhone tab is told about the home screen, and a closed prompt stays quiet', async () => {
  useDevice(IPHONE);
  localStorage.setItem('voiceroom.install-earned', '1');
  const first = await promptFor({ needsHomeScreen: true });
  expect(first.prompts.pushPrompt.value).toBe('install');
  first.prompts.closePushPrompt();
  expect(first.prompts.pushPrompt.value).toBeNull();
  first.stop();

  const next = await promptFor({ needsHomeScreen: true });
  expect(next.prompts.pushPrompt.value).toBeNull();
  next.stop();
});

test('the permission is offered on a phone only while it can still be asked', async () => {
  useDevice(IPHONE);
  const asked = await promptFor({ supported: true });
  expect(asked.prompts.pushPrompt.value).toBe('permission');
  asked.stop();

  const active = await promptFor({ supported: true, active: true });
  expect(active.prompts.pushPrompt.value).toBeNull();
  active.stop();

  stubPermission('denied');
  const denied = await promptFor({ supported: true });
  expect(denied.prompts.pushPrompt.value).toBeNull();
  denied.stop();

  stubPermission('default');
  useDevice(WINDOWS);
  const desktop = await promptFor({ supported: true });
  expect(desktop.prompts.pushPrompt.value).toBeNull();
  desktop.stop();
});

test('a refused permission closes the prompt and says where to allow it', async () => {
  stubPermission('denied');
  const onClose = vi.fn();
  const onToast = vi.fn();
  await renderWithApp(PushPromptDialog, { props: { kind: 'permission', onClose, onToast } });
  await fireEvent.click(screen.getByRole('button', { name: 'Включить уведомления' }));
  await vi.waitFor(() => expect(onClose).toHaveBeenCalledOnce());
  expect(onToast).toHaveBeenCalledWith('Разрешите уведомления в настройках телефона');
});

test('a dismissed request keeps the prompt without an error, and it can be tried again', async () => {
  const answers: Array<(answer: NotificationPermission) => void> = [];
  vi.stubGlobal('Notification', {
    permission: 'default',
    requestPermission: vi.fn(() => new Promise<NotificationPermission>((resolve) => answers.push(resolve)))
  });
  const onClose = vi.fn();
  const onToast = vi.fn();
  await renderWithApp(PushPromptDialog, { props: { kind: 'permission', onClose, onToast } });
  const enable = screen.getByRole('button', { name: 'Включить уведомления' });
  expect(screen.queryByText('Ответьте на запрос браузера')).toBeNull();

  await fireEvent.click(enable);
  expect(await screen.findByText('Ответьте на запрос браузера')).toBeTruthy();
  answers[0]?.('default');
  await vi.waitFor(() => expect(screen.queryByText('Ответьте на запрос браузера')).toBeNull());
  expect(onToast).not.toHaveBeenCalled();
  expect(onClose).not.toHaveBeenCalled();

  await fireEvent.click(enable);
  await vi.waitFor(() => expect(answers).toHaveLength(2));
});

test('the install prompt lists the steps and offers no permission button', async () => {
  await renderWithApp(PushPromptDialog, { props: { kind: 'install' } });
  expect(screen.getAllByRole('listitem')).toHaveLength(3);
  expect(screen.queryByRole('button', { name: 'Включить уведомления' })).toBeNull();
});

// Last: the mark stays for as long as the page does.
test('after a typed password only an iPhone is offered the permission at once', async () => {
  markPasswordSignIn();
  useDevice(ANDROID);
  const android = await promptFor({ supported: true });
  expect(android.prompts.pushPrompt.value).toBeNull();
  android.stop();

  useDevice(IPHONE);
  const iphone = await promptFor({ supported: true });
  expect(iphone.prompts.pushPrompt.value).toBe('permission');
  iphone.stop();
});
