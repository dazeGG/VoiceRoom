import { fireEvent, screen, within } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, test, vi } from 'vitest';
import { defineComponent, h } from 'vue';
import type { AuthUser } from '@/api/auth';
import SettingsModal from '@/features/home/components/SettingsModal.vue';
import GuestCallSettings from '@/features/home/components/settings/GuestCallSettings.vue';
import { installWebCallPortsForTest } from '../helpers/call-ports';
import { useSessionStore } from '@/features/auth/session.store';
import { stubFetch } from '../fixtures/fetch.ts';
import { installFakeWebSocket } from '../fixtures/fake-websocket.ts';
import { authUser } from '../fixtures/users.ts';
import { stubOverlayDom } from '../helpers/overlay-dom.ts';
import { stubCanvasAndImages } from '../helpers/fake-canvas.ts';
import { instanceOf } from '../helpers/assert.ts';
import { renderWithApp } from '../helpers/render.ts';

vi.mock(
  '@/shared/components/AvatarCropDialog/canvas-2d.ts',
  async () => (await import('../helpers/fake-canvas.ts')).fakeCanvas2d
);

const saved = authUser({
  displayName: 'Аня',
  avatarUrl: '/avatars/anya.webp',
  createdAt: Date.UTC(2026, 10, 15)
});

beforeEach(stubOverlayDom);

async function renderSettings(user: AuthUser = saved) {
  const props = {
    open: true,
    tab: 'profile' as const,
    onClose: vi.fn(),
    onToast: vi.fn(),
    onLogout: vi.fn()
  };
  const Host = defineComponent({
    inheritAttrs: false,
    setup(_, { attrs }) {
      const session = useSessionStore();
      return () => h(SettingsModal, { ...attrs, open: attrs.open === true, user: session.user ?? user });
    }
  });
  const view = await renderWithApp(Host, { props });
  const session = useSessionStore(view.pinia);
  session.setUser(user);
  return { ...view, props, session };
}

const profileImage = () => screen.queryByRole('dialog', { name: 'Настройки' })?.querySelector('img') ?? null;
const profilePreview = () => within(screen.getByRole('region', { name: 'Так вас видят другие' }));

// The name sits behind a pencil on the card; this opens its field.
async function editName(): Promise<HTMLElement> {
  await userEvent.click(screen.getByRole('button', { name: 'Изменить имя' }));
  return screen.getByRole('textbox', { name: 'Имя' });
}

test('the profile is the card others see: name, login and join date once, no online dot for oneself', async () => {
  await renderSettings(authUser({ ...saved, login: 'anya' }));

  const preview = profilePreview();
  expect(preview.getByText('Аня')).toBeTruthy();
  expect(preview.getByText('@anya')).toBeTruthy();
  expect(preview.getByText('В VoiceRoom с ноября 2026')).toBeTruthy();
  expect(screen.getAllByText('Аня')).toHaveLength(1);
  expect(screen.getAllByText('@anya')).toHaveLength(1);
  expect(screen.getAllByText('В VoiceRoom с ноября 2026')).toHaveLength(1);
  expect(screen.queryByRole('textbox', { name: 'Имя' })).toBeNull();
  expect(screen.getByRole('region', { name: 'Так вас видят другие' }).querySelector('.ui-avatar__dot')).toBeNull();
});

test('the pencil opens the name field in place of the name, and Escape puts the saved name back', async () => {
  const { calls } = stubFetch({});
  const { props } = await renderSettings();

  const input = await editName();
  expect(input).toHaveProperty('value', 'Аня');
  expect(document.activeElement).toBe(input);
  expect(screen.queryByRole('button', { name: 'Изменить имя' })).toBeNull();
  await userEvent.clear(input);
  await userEvent.type(input, 'Черновик');
  await userEvent.keyboard('{Escape}');

  expect(screen.queryByRole('textbox', { name: 'Имя' })).toBeNull();
  expect(profilePreview().getByText('Аня')).toBeTruthy();
  expect(screen.getByRole('dialog', { name: 'Настройки' })).toBeTruthy();
  expect(props.onClose).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Изменить имя' }));
  expect(await editName()).toHaveProperty('value', 'Аня');
  expect(calls.filter((call) => call.url === '/api/auth/profile')).toEqual([]);
});

test('the checkmark on an unchanged name just closes the field', async () => {
  const { calls } = stubFetch({});
  await renderSettings();

  await editName();
  await userEvent.click(screen.getByRole('button', { name: 'Сохранить' }));

  expect(screen.queryByRole('textbox', { name: 'Имя' })).toBeNull();
  expect(calls.filter((call) => call.url === '/api/auth/profile')).toEqual([]);
});

test('copying the profile handle reports success inline', async () => {
  const { props } = await renderSettings(authUser({ login: 'anya' }));
  const user = userEvent.setup();

  await user.click(screen.getByRole('button', { name: 'Скопировать логин' }));

  expect(await navigator.clipboard.readText()).toBe('@anya');
  expect(await screen.findByText('Скопировано')).toBeTruthy();
  expect(props.onToast).not.toHaveBeenCalled();
});

async function pickAndCrop(): Promise<void> {
  const input = instanceOf(screen.getByLabelText('Аватар'), HTMLInputElement, 'avatar input');
  await userEvent.upload(input, new File(['picture'], 'me.png', { type: 'image/png' }));
  const done = await screen.findByRole('button', { name: 'Готово' });
  await vi.waitFor(() => expect(done).toHaveProperty('disabled', false));
  await userEvent.click(done);
}

test('confirming the crop uploads the avatar independently of the name', async () => {
  stubCanvasAndImages();
  const updated = authUser({ ...saved, avatarUrl: '/avatars/anya-2.webp' });
  const { calls } = stubFetch({ 'POST /api/auth/avatar': { body: { ok: true, user: updated } } });
  const { props, session } = await renderSettings();

  await pickAndCrop();
  expect(screen.queryByRole('dialog', { name: 'Аватар профиля' })).toBeNull();
  expect(profileImage()?.getAttribute('src')).toBe('/avatars/anya-2.webp');
  expect(screen.queryByRole('textbox', { name: 'Имя' })).toBeNull();
  expect(calls.filter((call) => call.url === '/api/auth/profile')).toEqual([]);
  const upload = calls.find((call) => call.url === '/api/auth/avatar');
  expect(upload?.method).toBe('POST');
  expect(instanceOf(upload?.body, FormData, 'upload body').get('avatar')).toBeInstanceOf(Blob);
  expect(session.user?.avatarUrl).toBe('/avatars/anya-2.webp');
  expect(props.onToast).toHaveBeenCalledWith('Изменения сохранены');
  expect(props.onClose).not.toHaveBeenCalled();
});

test('deleting the avatar saves immediately and preserves an unsaved name', async () => {
  const updated = authUser({ ...saved, avatarUrl: null });
  const { calls } = stubFetch({ 'DELETE /api/auth/avatar': { body: { ok: true, user: updated } } });
  const { props, session } = await renderSettings();

  expect(profileImage()?.getAttribute('src')).toBe('/avatars/anya.webp');
  const input = await editName();
  await userEvent.clear(input);
  await userEvent.type(input, 'Черновик');
  await userEvent.click(screen.getByRole('button', { name: 'Удалить аватар' }));
  expect(profileImage()).toBeNull();
  expect(screen.queryByRole('button', { name: 'Удалить аватар' })).toBeNull();
  expect(screen.getByRole('button', { name: 'Загрузить аватар' })).toBeTruthy();

  expect(calls.map((call) => `${call.method} ${call.url}`)).toContain('DELETE /api/auth/avatar');
  expect(calls.filter((call) => call.url === '/api/auth/profile')).toEqual([]);
  expect(session.user?.avatarUrl).toBeNull();
  expect(input).toHaveProperty('value', 'Черновик');
  expect(props.onClose).not.toHaveBeenCalled();
});

test('a failed upload keeps the crop modal available for retry', async () => {
  stubCanvasAndImages();
  stubFetch({ 'POST /api/auth/avatar': { status: 400, body: { ok: false, error: 'Недопустимый аватар' } } });
  await renderSettings();

  await pickAndCrop();
  expect(screen.getByRole('dialog', { name: 'Аватар профиля' })).toBeTruthy();
  expect(screen.getByRole('alert').textContent).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Готово' })).toHaveProperty('disabled', false);
});

test('the checkmark saves only the name, shows it on the card and the profile stays open', async () => {
  const updated = authUser({ ...saved, displayName: 'Анна' });
  const { calls } = stubFetch({ 'POST /api/auth/profile': { body: { ok: true, user: updated } } });
  const { props } = await renderSettings();

  const input = await editName();
  await userEvent.clear(input);
  await userEvent.type(input, 'Анна');
  await userEvent.click(screen.getByRole('button', { name: 'Сохранить' }));
  expect(calls.find((call) => call.url === '/api/auth/profile')?.body).toEqual({ displayName: 'Анна' });
  expect(calls.filter((call) => call.url === '/api/auth/avatar')).toEqual([]);
  expect(profileImage()?.getAttribute('src')).toBe('/avatars/anya.webp');
  expect(await profilePreview().findByText('Анна')).toBeTruthy();
  expect(screen.queryByRole('textbox', { name: 'Имя' })).toBeNull();
  expect(props.onToast).not.toHaveBeenCalled();
  expect(props.onClose).not.toHaveBeenCalled();
});

test('a file that is not an image, or is too large, never reaches the crop dialog', async () => {
  const { props } = await renderSettings();
  const input = instanceOf(screen.getByLabelText('Аватар'), HTMLInputElement, 'avatar input');

  await fireEvent.change(input, { target: { files: [new File(['text'], 'notes.txt', { type: 'text/plain' })] } });
  expect(props.onToast).toHaveBeenLastCalledWith('Выберите изображение JPEG, PNG или WebP');

  const huge = new File([new Uint8Array(5 * 1024 * 1024 + 1)], 'huge.png', { type: 'image/png' });
  await fireEvent.change(input, { target: { files: [huge] } });
  expect(props.onToast).toHaveBeenLastCalledWith('Изображение должно быть меньше 5 МБ');
  expect(screen.queryByRole('dialog', { name: 'Аватар профиля' })).toBeNull();
});

test('a refused name keeps the field open with what was typed and settings stay open', async () => {
  const { calls } = stubFetch({
    'POST /api/auth/profile': { status: 400, body: { ok: false, error: 'Имя занято' } }
  });
  const { props } = await renderSettings();

  const input = await editName();
  await userEvent.clear(input);
  await userEvent.type(input, 'Анна');
  await userEvent.keyboard('{Enter}');
  expect(calls.find((call) => call.url === '/api/auth/profile')?.body).toEqual({ displayName: 'Анна' });
  expect(props.onClose).not.toHaveBeenCalled();
  expect(props.onToast).toHaveBeenLastCalledWith(expect.any(String));
  expect(screen.getByRole('textbox', { name: 'Имя' })).toHaveProperty('value', 'Анна');
});

test('an account without a display name starts with its current login in the name field', async () => {
  const account = authUser({ login: 'anya', displayName: '' });
  await renderSettings(account);

  expect(profilePreview().getByText('anya')).toBeTruthy();
  expect(profilePreview().getByText('@anya')).toBeTruthy();
  expect(await editName()).toHaveProperty('value', 'anya');
});

test('unsaved edits survive another tab, and reopening the settings starts from what is saved', async () => {
  installFakeWebSocket();
  stubFetch({
    'GET /api/blocks': { body: { ok: true, blocked: [], users: [] } },
    'GET /api/privacy': {
      body: { ok: true, privacy: { messagesFrom: 'everyone', callsFrom: 'friends', allowList: [] } }
    }
  });
  const view = await renderSettings();
  const { props } = view;

  const input = await editName();
  await userEvent.clear(input);
  await userEvent.type(input, 'Черновик');

  await view.rerender({ ...props, tab: 'privacy' });
  expect(await screen.findByText('Заблокированных пользователей нет.')).toBeTruthy();
  await view.rerender({ ...props, tab: 'profile' });
  expect(screen.getByRole('textbox', { name: 'Имя' })).toHaveProperty('value', 'Черновик');

  await view.rerender({ ...props, open: false });
  await view.rerender({ ...props, open: true, tab: 'profile' });
  expect(screen.queryByRole('textbox', { name: 'Имя' })).toBeNull();
  expect(profilePreview().getByText('Аня')).toBeTruthy();
  expect(profileImage()?.getAttribute('src')).toBe('/avatars/anya.webp');
});

test('the avatar control says whether it uploads or changes, and delete is offered only for an avatar', async () => {
  const first = await renderSettings(authUser({ avatarUrl: null }));
  expect(screen.getByRole('button', { name: 'Загрузить аватар' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Удалить аватар' })).toBeNull();
  first.unmount();

  await renderSettings();
  expect(screen.getByRole('button', { name: 'Сменить аватар' })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Удалить аватар' })).toBeTruthy();
});

test('guests see legal links and only guest settings actions', async () => {
  await installWebCallPortsForTest();
  await renderWithApp(GuestCallSettings);

  const settings = within(screen.getByRole('dialog', { name: 'Настройки' }));
  const legal = within(settings.getByRole('navigation', { name: 'Правовая информация' }));
  for (const name of ['Пользовательское соглашение', 'Политика обработки персональных данных', 'Лицензии']) {
    expect(legal.getByRole('link', { name }).getAttribute('target')).toBe('_blank');
  }
  expect(settings.queryByRole('button', { name: 'Написать разработчику' })).toBeNull();
  expect(settings.queryByRole('button', { name: 'Выйти' })).toBeNull();
});

test('a guest edits the remembered name and keeps a cropped avatar in this browser', async () => {
  localStorage.clear();
  localStorage.setItem('voice-room:name', 'Алиса');
  stubCanvasAndImages();
  await installWebCallPortsForTest();
  const settings = await renderWithApp(GuestCallSettings);
  const input = settings.getByRole('textbox', { name: 'Имя' });
  const save = settings.getByRole('button', { name: 'Сохранить' });
  const preview = within(settings.getByRole('region', { name: 'Так вас видят в комнате' }));
  expect(input).toHaveProperty('value', 'Алиса');
  expect(settings.getByText('гость')).toBeTruthy();
  expect(settings.queryByText('Имя и аватар хранятся только в этом браузере.')).toBeNull();
  expect(preview.getByRole('heading', { name: /^Алиса/ })).toBeTruthy();
  expect(save).toHaveProperty('disabled', true);
  const user = userEvent.setup();
  await user.clear(input);
  await user.type(input, 'Гость Аня');
  expect(preview.getByRole('heading', { name: /^Алиса/ })).toBeTruthy();
  expect(save).toHaveProperty('disabled', false);
  await user.click(save);
  expect(localStorage.getItem('voice-room:name')).toBe('Гость Аня');
  expect(preview.getByRole('heading', { name: /^Гость Аня/ })).toBeTruthy();
  expect(save).toHaveProperty('disabled', true);
  await pickAndCrop();
  await vi.waitFor(() => expect(localStorage.getItem('voice-room:guest-avatar')).toMatch(/^data:image\//));
  await user.click(settings.getByRole('button', { name: 'Удалить аватар' }));
  expect(localStorage.getItem('voice-room:guest-avatar')).toBeNull();
  localStorage.clear();
});
