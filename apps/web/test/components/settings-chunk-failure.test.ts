import { fireEvent, screen } from '@testing-library/vue';
import { defineComponent, h } from 'vue';
import { expect, test, vi } from 'vitest';
import LobbyAccountDialogs from '@/features/home/components/LobbyAccountDialogs.vue';
import { useAccountPrompts } from '@/features/home/model/use-account-prompts';
import { authUser } from '../fixtures/users';
import { FakeWebSocket } from '../fixtures/fake-websocket';
import { stubFetch } from '../fixtures/fetch';
import { stubMatchMedia } from '../helpers/match-media';
import { renderWithApp } from '../helpers/render';

const chunk = vi.hoisted(() => ({ offline: true }));

vi.mock('@/features/home/components/SettingsModal.vue', () => {
  if (chunk.offline) throw new Error('Failed to fetch dynamically imported module');
  return { default: defineComponent(() => () => h('p', 'Test lobby settings')) };
});

test('a failed settings download says so and lets the next click try again', async () => {
  stubMatchMedia();
  stubFetch({});
  vi.stubGlobal('WebSocket', FakeWebSocket);
  const toast = vi.fn();
  const user = authUser({ id: 'ada', login: 'ada' });
  let open = () => false;
  const Host = defineComponent(() => {
    const prompts = useAccountPrompts({
      user: () => user,
      voiceActive: () => false,
      lobbyDialogOpen: () => false,
      onToast: () => {}
    });
    open = () => prompts.settingsOpen.value;
    return () => [
      h('button', { onClick: () => prompts.openSettings() }, 'Open settings'),
      h(LobbyAccountDialogs, {
        prompts,
        user,
        notificationUsers: [],
        notificationRooms: [],
        loggingOut: false,
        onToast: toast
      })
    ];
  });
  await renderWithApp(Host);

  await fireEvent.click(screen.getByRole('button', { name: 'Open settings' }));
  await vi.waitFor(() => expect(toast).toHaveBeenCalledWith('Не удалось загрузить настройки', { variant: 'error' }));
  expect(open()).toBe(false);

  chunk.offline = false;
  await fireEvent.click(screen.getByRole('button', { name: 'Open settings' }));
  expect(await screen.findByText('Test lobby settings')).toBeTruthy();
  expect(toast).toHaveBeenCalledOnce();
});
