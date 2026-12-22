import { screen, waitFor, within } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { isRecord } from '@voiceroom/shared/guards';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import AppSettings from '@/features/home/components/settings/AppSettings.vue';
import type { OverlayPreviewPerson } from '@/features/home/components/settings/types';
import { useAppUpdateStore } from '@/features/app-update/app-update.store';
import { useCallActivityStore } from '@/shared/call-activity.store';
import { stubMatchMedia } from '../helpers/match-media';
import { stubOverlayDom } from '../helpers/overlay-dom';
import { instanceOf } from '../helpers/assert';
import { renderWithApp } from '../helpers/render';

const support = {
  desktopApp: true,
  mac: false,
  globalHotkeys: false,
  autostart: false,
  overlay: false,
  diagnostics: false
};
const me: OverlayPreviewPerson = { name: 'Кирилл', avatarUrl: null, avatarColorKey: 'teal' };
const oldOverlay = {
  enabled: true,
  anchor: 'top-left',
  avatarSize: 'medium',
  showNames: true,
  allowedExecutables: ['arena.exe']
};
const newOverlay = {
  ...oldOverlay,
  nameMode: 'always',
  participants: 'all',
  nameBackground: 60,
  showViewers: true
};

beforeEach(() => {
  stubOverlayDom();
  stubMatchMedia();
});
afterEach(() => {
  vi.unstubAllGlobals();
  delete window.voiceRoomRuntime;
});

function stubRuntime(version = '1.11.0'): void {
  window.voiceRoomRuntime = { isDesktop: true, platform: 'win32', version };
}

async function renderApp(overrides: Partial<typeof support> = {}) {
  const onToast = vi.fn();
  const view = await renderWithApp(AppSettings, { props: { support: { ...support, ...overrides }, me, onToast } });
  return { ...view, onToast };
}

type UpdateBridge = NonNullable<Window['voiceRoomDesktopUpdate']>;

function stubUpdate(check?: UpdateBridge['check'], install: UpdateBridge['install'] = async () => {}) {
  const bridge: UpdateBridge = {
    getState: async () => ({ status: 'none', version: '' }),
    onState: () => () => {},
    install: vi.fn(install),
    ...(check ? { check: vi.fn(check) } : {})
  };
  vi.stubGlobal('voiceRoomDesktopUpdate', bridge);
  return bridge;
}

function stubOverlay(settings: Record<string, unknown>, setSettings?: (patch: unknown) => Promise<unknown>) {
  const sent: unknown[] = [];
  let current = { ...settings };
  vi.stubGlobal('voiceRoomDesktopOverlay', {
    addGame: vi.fn(async () => current),
    getForeground: vi.fn(async () => ({ exe: '', game: false, label: '', reason: '', title: '' })),
    getSettings: vi.fn(async () => current),
    preview: vi.fn(async () => ({})),
    removeGame: vi.fn(async () => current),
    setSettings: vi.fn(async (patch: Record<string, unknown>) => {
      sent.push(patch);
      if (setSettings) return setSettings(patch);
      current = { ...current, ...patch };
      return current;
    }),
    setSnapshot: vi.fn(async () => ({})),
    setSuspended: vi.fn(async () => ({}))
  });
  return sent;
}

test('the application settings keep desktop build information out of the page', async () => {
  vi.stubGlobal('voiceRoomDesktop', { isDesktop: true, version: '1.8.0', buildHash: '41c913b0abcdef' });
  await renderApp();
  expect(screen.queryByText(/^Сборка /)).toBeNull();
});

test('a checked and current app says it is the latest version only after a check answered ok', async () => {
  stubRuntime();
  stubUpdate(async () => ({ status: 'none', version: '', ok: true }));
  await renderApp();

  expect(screen.getByText('VoiceRoom 1.11.0')).toBeTruthy();
  expect(screen.queryByText('Последняя версия')).toBeNull();
  await userEvent.click(screen.getByRole('button', { name: 'Проверить обновления' }));

  expect(await screen.findByText('Последняя версия')).toBeTruthy();
  expect(window.voiceRoomDesktopUpdate?.check).toHaveBeenCalledOnce();
});

test('a check that fails says so and never claims the latest version', async () => {
  stubRuntime();
  stubUpdate(async () => ({ status: 'none', version: '', ok: false }));
  const { onToast } = await renderApp();

  await userEvent.click(screen.getByRole('button', { name: 'Проверить обновления' }));

  await waitFor(() => expect(onToast).toHaveBeenCalledWith('Не удалось проверить обновления', { variant: 'error' }));
  expect(screen.queryByText('Последняя версия')).toBeNull();
  expect(screen.getByRole('button', { name: 'Проверить обновления' })).toBeTruthy();
});

test('a check that throws counts as failed', async () => {
  stubRuntime();
  stubUpdate(async () => {
    throw new Error('offline');
  });
  const { onToast } = await renderApp();

  await userEvent.click(screen.getByRole('button', { name: 'Проверить обновления' }));

  await waitFor(() => expect(onToast).toHaveBeenCalledOnce());
  expect(screen.queryByText('Последняя версия')).toBeNull();
});

test('while a check runs the button shows it and a second press is ignored', async () => {
  stubRuntime();
  let answer: (value: { status: 'none'; version: string; ok: boolean }) => void = () => {};
  const bridge = stubUpdate(() => new Promise((resolve) => (answer = resolve)));
  await renderApp();

  await userEvent.click(screen.getByRole('button', { name: 'Проверить обновления' }));
  const busy = await screen.findByRole('button', { name: 'Проверяем…' });
  expect(busy.getAttribute('aria-busy')).toBe('true');
  expect(screen.getByText('Проверяем обновления…')).toBeTruthy();
  await userEvent.click(busy);
  expect(bridge.check).toHaveBeenCalledOnce();

  answer({ status: 'none', version: '', ok: true });
  expect(await screen.findByText('Последняя версия')).toBeTruthy();
});

test('an older shell without a check offers no button and no claim about the latest version', async () => {
  stubRuntime();
  stubUpdate();
  await renderApp();

  expect(screen.getByText('VoiceRoom 1.11.0')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Проверить обновления' })).toBeNull();
  expect(screen.queryByText('Последняя версия')).toBeNull();
});

test('a ready release offers the restart with the installed version beside it', async () => {
  stubRuntime();
  const bridge = stubUpdate(async () => ({ status: 'none', version: '', ok: true }));
  const { pinia } = await renderApp();
  useAppUpdateStore(pinia).shell = { status: 'ready', version: '1.12.0' };

  expect(await screen.findByText('VoiceRoom 1.12.0 готов')).toBeTruthy();
  expect(screen.getByText('Сейчас установлен 1.11.0')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Проверить обновления' })).toBeNull();
  await userEvent.click(screen.getByRole('button', { name: 'Перезапустить' }));
  expect(bridge.install).toHaveBeenCalledOnce();
});

test('during a call a ready release waits for the call to end instead of offering the restart', async () => {
  stubRuntime();
  stubUpdate(async () => ({ status: 'none', version: '', ok: true }));
  const { pinia } = await renderApp();
  useAppUpdateStore(pinia).shell = { status: 'ready', version: '1.12.0' };
  useCallActivityStore(pinia).active = true;

  expect(await screen.findByText('VoiceRoom 1.12.0 готов')).toBeTruthy();
  expect(screen.getByText('после звонка')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Перезапустить' })).toBeNull();
});

test('a download in progress is shown as such', async () => {
  stubRuntime();
  stubUpdate(async () => ({ status: 'none', version: '', ok: true }));
  const { pinia } = await renderApp();
  useAppUpdateStore(pinia).shell = { status: 'downloading', version: '1.12.0' };

  expect(await screen.findByText('Загружаем VoiceRoom 1.12.0…')).toBeTruthy();
  expect(screen.queryByRole('button')).toBeNull();
  expect(screen.queryByText('Последняя версия')).toBeNull();
});

test('the latest-version claim goes away when the shell reports a release later', async () => {
  stubRuntime();
  let push: (payload: unknown) => void = () => {};
  const bridge = stubUpdate(async () => ({ status: 'none', version: '', ok: true }));
  bridge.onState = (handler) => {
    push = handler;
    return () => {};
  };
  const { pinia } = await renderApp();
  const unbind = useAppUpdateStore(pinia).bind();
  await userEvent.click(screen.getByRole('button', { name: 'Проверить обновления' }));
  expect(await screen.findByText('Последняя версия')).toBeTruthy();

  push({ status: 'downloading', version: '1.12.0' });

  await waitFor(() => expect(screen.queryByText('Последняя версия')).toBeNull());
  expect(screen.getByText('Загружаем VoiceRoom 1.12.0…')).toBeTruthy();
  unbind();
});

const overlaySupport = { overlay: true };

test('a newer shell gets the full overlay settings and sends nameMode, never showNames', async () => {
  stubRuntime();
  const sent = stubOverlay(newOverlay);
  await renderApp(overlaySupport);

  expect(await screen.findByRole('radiogroup', { name: 'Имена' })).toBeTruthy();
  expect(screen.getByRole('radiogroup', { name: 'Участники' })).toBeTruthy();
  expect(screen.getByRole('slider', { name: 'Фон под именами' })).toBeTruthy();
  expect(screen.getByRole('switch', { name: 'Зрители стрима' })).toBeTruthy();
  expect(screen.queryByRole('switch', { name: 'Имена участников' })).toBeNull();

  await userEvent.click(screen.getByRole('radio', { name: 'Когда говорят' }));
  await userEvent.click(screen.getByRole('radio', { name: 'Только кто говорит' }));
  await userEvent.click(screen.getByRole('radio', { name: 'Большие' }));
  await userEvent.click(screen.getByRole('radio', { name: 'Справа снизу' }));
  await userEvent.click(screen.getByRole('switch', { name: 'Зрители стрима' }));

  await waitFor(() => expect(sent).toHaveLength(5));
  expect(sent).toEqual([
    { nameMode: 'speaking' },
    { participants: 'speaking' },
    { avatarSize: 'large' },
    { anchor: 'bottom-right' },
    { showViewers: false }
  ]);
});

test('an older shell keeps names as one switch and hides the rows it cannot honour', async () => {
  stubRuntime();
  const sent = stubOverlay(oldOverlay);
  await renderApp(overlaySupport);

  const names = await screen.findByRole('switch', { name: 'Имена участников' });
  expect(screen.queryByRole('radiogroup', { name: 'Имена' })).toBeNull();
  expect(screen.queryByRole('radiogroup', { name: 'Участники' })).toBeNull();
  expect(screen.queryByRole('slider', { name: 'Фон под именами' })).toBeNull();
  expect(screen.queryByRole('switch', { name: 'Зрители стрима' })).toBeNull();
  expect(screen.queryByRole('figure', { name: 'Предпросмотр оверлея' })).toBeNull();
  expect(screen.getByRole('radiogroup', { name: 'Размер аватаров' })).toBeTruthy();

  await userEvent.click(names);

  await waitFor(() => expect(sent).toEqual([{ showNames: false }]));
});

test('the preview shows the real name and follows the settings', async () => {
  stubRuntime();
  stubOverlay(newOverlay);
  await renderApp(overlaySupport);

  const preview = await screen.findByRole('figure', { name: 'Предпросмотр оверлея' });
  const first = instanceOf(within(preview).getAllByRole('list').at(0), HTMLElement, 'first preview frame');
  expect(within(first).getByText('Кирилл')).toBeTruthy();
  expect(within(first).getByText('Alex')).toBeTruthy();
  expect(within(first).getByText('Maya')).toBeTruthy();
  expect(within(first).getByRole('img', { name: 'Смотрит ваш стрим' })).toBeTruthy();
  expect(within(first).getByRole('img', { name: 'Микрофон выключен' })).toBeTruthy();

  await userEvent.click(screen.getByRole('radio', { name: 'Когда говорят' }));
  expect(within(first).queryByText('Кирилл')).toBeNull();
  expect(within(first).getByText('Alex')).toBeTruthy();

  await userEvent.click(screen.getByRole('radio', { name: 'Только кто говорит' }));
  expect(within(first).queryByText('Maya')).toBeNull();
  expect(within(first).queryByRole('img', { name: 'Микрофон выключен' })).toBeNull();

  await userEvent.click(screen.getByRole('switch', { name: 'Зрители стрима' }));
  expect(within(first).queryByRole('img', { name: 'Смотрит ваш стрим' })).toBeNull();
});

test('dragging the slider sends one patch at a time and ends on the last value', async () => {
  stubRuntime();
  const release: (() => void)[] = [];
  const sent = stubOverlay(
    newOverlay,
    (patch) =>
      new Promise((resolve) => release.push(() => resolve({ ...newOverlay, ...(isRecord(patch) ? patch : {}) })))
  );
  await renderApp(overlaySupport);
  const slider = await screen.findByRole('slider', { name: 'Фон под именами' });
  slider.focus();

  await userEvent.keyboard('{ArrowRight}{ArrowRight}{ArrowRight}');
  expect(screen.getByText('75%')).toBeTruthy();
  expect(slider.getAttribute('aria-valuenow')).toBe('75');
  expect(sent).toEqual([{ nameBackground: 65 }]);

  release.shift()?.();
  await waitFor(() => expect(sent).toEqual([{ nameBackground: 65 }, { nameBackground: 75 }]));
  release.shift()?.();
  await waitFor(() => expect(screen.getByText('75%')).toBeTruthy());
  expect(slider.getAttribute('aria-valuenow')).toBe('75');
});

test('saving does not disable a control or move focus away from it', async () => {
  stubRuntime();
  const release: (() => void)[] = [];
  stubOverlay(
    newOverlay,
    (patch) =>
      new Promise((resolve) => release.push(() => resolve({ ...newOverlay, ...(isRecord(patch) ? patch : {}) })))
  );
  await renderApp(overlaySupport);

  const large = await screen.findByRole('radio', { name: 'Большие' });
  await userEvent.click(large);
  expect(document.activeElement).toBe(large);
  for (const control of [
    ...screen.getAllByRole('radio'),
    screen.getByRole('switch', { name: 'Показывать оверлей' }),
    screen.getByRole('slider', { name: 'Фон под именами' })
  ]) {
    expect(control.hasAttribute('disabled')).toBe(false);
    expect(control.getAttribute('aria-disabled')).not.toBe('true');
  }
  release.shift()?.();
  await waitFor(() => expect(document.activeElement).toBe(large));
});

test('with the overlay off its dependent controls stay visible but cannot be changed', async () => {
  stubRuntime();
  stubOverlay({ ...newOverlay, enabled: false });
  await renderApp(overlaySupport);

  const names = await screen.findByRole('radio', { name: 'Всегда' });
  expect(names.hasAttribute('disabled')).toBe(true);
  expect(screen.getByRole('switch', { name: 'Показывать оверлей' }).hasAttribute('disabled')).toBe(false);
});
