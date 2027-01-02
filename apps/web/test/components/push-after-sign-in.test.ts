// A browser offers to save a typed password with its own banner, so the automatic
// permission prompt of a phone lobby waits for the next visit.

import { screen } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { createPinia, setActivePinia } from 'pinia';
import { expect, test, vi } from 'vitest';
import AuthDialog from '@/features/auth/AuthDialog.vue';
import { useSessionStore } from '@/features/auth/session.store';
import { usePushNotificationsStore } from '@/features/home/model/push-notifications.store';
import { duePushPrompt } from '@/features/home/model/push-prompt';
import { applyDesktopBoundaryToDocument } from '@/platform/desktop-boundary';
import { stubFetch } from '../fixtures/fetch.ts';
import { authUser } from '../fixtures/users.ts';
import { renderWithApp } from '../helpers/render.ts';

function duePrompt() {
  setActivePinia(createPinia());
  const push = usePushNotificationsStore();
  push.$patch({ loaded: true, serverEnabled: true, supported: true });
  return duePushPrompt(push);
}

test('the permission prompt does not follow a password sign-in in the same visit', async () => {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(
    'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 Chrome/146.0 Mobile Safari/537.36'
  );
  applyDesktopBoundaryToDocument();
  vi.stubGlobal('Notification', { permission: 'default' });
  expect(duePrompt()).toBe('permission');

  stubFetch({ 'POST /api/auth/login': { body: { ok: true, user: authUser({ login: 'ada' }) } } });
  const onAuthenticated = vi.fn();
  await renderWithApp(AuthDialog, { props: { mode: 'login', onAuthenticated } });
  useSessionStore().loaded = true;
  await userEvent.type(screen.getByLabelText('Логин'), 'ada');
  await userEvent.type(screen.getByLabelText('Пароль'), 'old-password');
  await userEvent.click(screen.getByRole('button', { name: 'Войти' }));
  await vi.waitFor(() => expect(onAuthenticated).toHaveBeenCalledOnce());

  expect(duePrompt()).toBeNull();
  vi.restoreAllMocks();
  applyDesktopBoundaryToDocument();
});
