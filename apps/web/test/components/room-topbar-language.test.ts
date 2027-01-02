import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { nextTick } from 'vue';
import userEvent from '@testing-library/user-event';
import RoomTopbar from '@/features/room/components/RoomTopbar.vue';
import { ROOM_SHELL_KEY } from '@/features/room/shell';
import { SIDEWAYS_PHONE_QUERY } from '@/platform/phone-layout';
import { PORTRAIT_PHONE_QUERY } from '@voiceroom/call/portrait-phone-query';
import { stubMatchMedia } from '../helpers/match-media';
import { useSessionStore } from '@/features/auth/session.store';
import { state as roomClientState } from '@voiceroom/call/engine/core/room-runtime.store';
import { useCallPageStore } from '@voiceroom/call/engine/core/call-page.store';
import { useAppearanceStore, GUEST_DOCK_AUTOHIDE_STORAGE_KEY } from '@/shared/appearance/appearance.store';
import GuestCallSettings from '@/features/home/components/settings/GuestCallSettings.vue';
import { participant } from '../fixtures/participant';
import { authUser } from '../fixtures/users';
import { renderWithApp } from '../helpers/render';

beforeEach(() => localStorage.clear());
afterEach(() => {
  roomClientState.self = null;
  localStorage.clear();
  document.documentElement.lang = 'ru';
});

test('unresolved and authenticated sessions have no language picker, even before room identity arrives', async () => {
  const view = await renderWithApp(RoomTopbar);
  expect(view.queryByRole('combobox')).toBeNull();

  useSessionStore(view.pinia).setUser(authUser());
  await nextTick();
  expect(view.queryByRole('combobox')).toBeNull();

  roomClientState.self = participant({ id: 'guest-peer', name: 'Гость', accountUserId: '' });
  await nextTick();
  expect(view.queryByRole('combobox')).toBeNull();
});

test('the room header omits the language picker when it is available in settings', async () => {
  const view = await renderWithApp(RoomTopbar, { props: { languageInSettings: true } });
  useSessionStore(view.pinia).setUser(null);
  await nextTick();

  expect(view.queryByRole('combobox', { name: 'Язык' })).toBeNull();
});

test('guests can change language, while sign-in hides the picker and sign-out restores the saved choice', async () => {
  const view = await renderWithApp(RoomTopbar);
  const session = useSessionStore(view.pinia);
  session.setUser(null);
  await nextTick();

  const picker = view.getByRole('combobox', { name: 'Язык' });
  expect(view.getAllByRole('option').map((option) => option.textContent)).toEqual(['Русский', 'English', 'Français']);
  expect(view.container.querySelector('.language-control__icon')).toBeTruthy();
  await userEvent.selectOptions(picker, 'fr');
  // The choice is kept once its catalogue has loaded.
  await vi.waitFor(() => expect(localStorage.getItem('voiceroom.locale')).toBe('fr'));

  session.setUser(authUser());
  await nextTick();
  expect(view.queryByRole('combobox')).toBeNull();

  session.clearSession();
  await nextTick();
  expect(view.getByRole('combobox', { name: 'Langue' })).toHaveProperty('value', 'fr');
});

test('in a guest call the header hides language and the settings dialog owns both preferences', async () => {
  const header = await renderWithApp(RoomTopbar);
  useSessionStore(header.pinia).setUser(null);
  useCallPageStore(header.pinia).screen = 'room';
  await nextTick();
  expect(header.queryByRole('combobox', { name: 'Язык' })).toBeNull();

  const settings = await renderWithApp(GuestCallSettings);
  const appearance = useAppearanceStore(settings.pinia);
  appearance.dockAutoHide = true;
  expect(settings.getByRole('button', { name: 'Загрузить аватар' }).textContent).toContain('Загрузить аватар');
  expect(settings.queryByRole('button', { name: 'Выйти из аккаунта' })).toBeNull();
  await userEvent.click(settings.getByRole('button', { name: 'Внешний вид' }));
  expect(await settings.findByRole('combobox', { name: 'Язык' })).toBeTruthy();
  const toggle = settings.getByRole('switch', { name: 'Скрывать панель звонка' });
  expect(toggle.getAttribute('aria-checked')).toBe('false');
  await userEvent.click(toggle);
  expect(toggle.getAttribute('aria-checked')).toBe('true');
  expect(localStorage.getItem(GUEST_DOCK_AUTOHIDE_STORAGE_KEY)).toBe('true');
  expect(appearance.dockAutoHide).toBe(true);
});

test('a phone on its side goes back to the lists from the room header', async () => {
  const back = vi.fn();
  const shell = { roomLeft: () => {}, roomsChanged: () => {}, back };
  const render = async (query: string, provided: boolean) => {
    stubMatchMedia([query]);
    const view = await renderWithApp(RoomTopbar, {
      global: { provide: provided ? { [ROOM_SHELL_KEY]: shell } : {} }
    });
    useCallPageStore(view.pinia).screen = 'room';
    await nextTick();
    return view;
  };

  const sideways = await render(SIDEWAYS_PHONE_QUERY, true);
  await userEvent.click(sideways.getByRole('button', { name: 'Назад' }));
  expect(back).toHaveBeenCalledOnce();
  sideways.unmount();

  // Upright the phone call has its own header, and without a host there is nowhere to go.
  const upright = await render(PORTRAIT_PHONE_QUERY, true);
  expect(upright.queryByRole('button', { name: 'Назад' })).toBeNull();
  upright.unmount();
  const standalone = await render(SIDEWAYS_PHONE_QUERY, false);
  expect(standalone.queryByRole('button', { name: 'Назад' })).toBeNull();
});
