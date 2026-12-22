// After a deploy an open tab shows "update available" in a corner instead of
// reloading under the user; the desktop shell's own update goes through the
// same notice, and nothing is applied during a call.

import { screen } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { expect, test, vi } from 'vitest';
import AppUpdateNotice from '@/features/app-update/AppUpdateNotice.vue';
import { pendingUpdate, useAppUpdateStore } from '@/features/app-update/app-update.store';
import { bindDesktopUpdate, normalizeDesktopUpdate } from '@/platform/desktop-update';
import { renderWithApp } from '../helpers/render';

type Bridge = NonNullable<Window['voiceRoomDesktopUpdate']>;

function desktopShell(state: unknown, install: Bridge['install'] = async () => {}) {
  let push: ((payload: unknown) => void) | null = null;
  const bridge: Bridge = {
    getState: async () => state,
    onState: (handler) => {
      push = handler;
      return () => {
        push = null;
      };
    },
    install: vi.fn(install)
  };
  vi.stubGlobal('voiceRoomDesktopUpdate', bridge);
  return { bridge, push: (payload: unknown) => push?.(payload) };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

/** Renders the notice with a store that was told what the page knows of the deploy. */
async function renderNotice(inCall: boolean, options: { webUpdated: boolean; reload?: () => void }) {
  const view = await renderWithApp(AppUpdateNotice, { props: { inCall } });
  const update = useAppUpdateStore(view.pinia);
  update.configure(options);
  return update;
}

test('a downloaded desktop shell wins over a web update: its restart brings both', () => {
  expect(pendingUpdate(false, null)).toBe('none');
  expect(pendingUpdate(true, null)).toBe('web');
  expect(pendingUpdate(true, { status: 'downloading', version: '1.5.0' })).toBe('web');
  expect(pendingUpdate(false, { status: 'ready', version: '1.5.0' })).toBe('app');
  expect(pendingUpdate(true, { status: 'ready', version: '1.5.0' })).toBe('app');
});

test('nothing shows while the app is current', async () => {
  await renderNotice(false, { webUpdated: false });
  expect(screen.queryByRole('status')).toBeNull();
});

test('a new web version is applied by a reload when the user asks', async () => {
  const reload = vi.fn();
  await renderNotice(false, { webUpdated: true, reload });

  expect((await screen.findByRole('status')).textContent).toContain('Доступно обновление');
  await userEvent.click(screen.getByRole('button', { name: 'Обновить' }));

  expect(reload).toHaveBeenCalledOnce();
});

test('during a call the notice only says the update waits for the call to end', async () => {
  await renderNotice(true, { webUpdated: true, reload: vi.fn() });

  expect((await screen.findByRole('status')).textContent).toContain('после звонка');
  expect(screen.queryByRole('button')).toBeNull();
});

test('a desktop shell with a downloaded release restarts into it instead of reloading the page', async () => {
  const { bridge } = desktopShell({ status: 'ready', version: '1.5.0' });
  const reload = vi.fn();
  const update = await renderNotice(false, { webUpdated: true, reload });
  const unbind = update.bind();
  await flush();

  expect((await screen.findByRole('status')).textContent).toContain('Обновление приложения готово');
  await userEvent.click(screen.getByRole('button', { name: 'Перезапустить' }));

  expect(bridge.install).toHaveBeenCalledOnce();
  expect(reload).not.toHaveBeenCalled();
  unbind();
});

test('a downloaded release during a call says it waits for the call, with no restart button', async () => {
  desktopShell({ status: 'ready', version: '1.5.0' });
  const update = await renderNotice(true, { webUpdated: false });
  const unbind = update.bind();
  await flush();

  const notice = await screen.findByRole('status');
  expect(notice.textContent).toContain('Обновление приложения готово');
  expect(notice.textContent).toContain('после звонка');
  expect(screen.queryByRole('button', { name: 'Перезапустить' })).toBeNull();
  unbind();
});

test('if the shell cannot restart, a reload still brings the new web app', async () => {
  desktopShell({ status: 'ready', version: '1.5.0' }, async () => {
    throw new Error('installer busy');
  });
  const reload = vi.fn();
  const update = await renderNotice(false, { webUpdated: false, reload });
  const unbind = update.bind();
  await flush();

  await update.apply();

  expect(reload).toHaveBeenCalledOnce();
  unbind();
});

test('the shell reports its update as it downloads and when it is ready', async () => {
  const shell = desktopShell({ status: 'downloading', version: '1.5.0' });
  const states: unknown[] = [];
  const unbind = bindDesktopUpdate((state) => states.push(state));
  await flush();
  shell.push({ status: 'ready', version: '1.5.0' });
  unbind();
  shell.push({ status: 'none' });

  expect(states).toEqual([
    { status: 'downloading', version: '1.5.0' },
    { status: 'ready', version: '1.5.0' }
  ]);
});

test('a browser or an older shell without the bridge has no desktop update', async () => {
  const states: unknown[] = [];
  const unbind = bindDesktopUpdate((state) => states.push(state));
  await flush();
  unbind();

  expect(states).toEqual([]);
  expect(normalizeDesktopUpdate({ status: 'bogus' })).toEqual({ status: 'none', version: '' });
});
