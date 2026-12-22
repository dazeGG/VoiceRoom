import { screen } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { useCallPageStore } from '@voiceroom/call/engine/core/call-page.store';
import { expect, test, vi } from 'vitest';
import StartRoomScreen from '@/features/room/components/StartRoomScreen.vue';
import { stubFetch } from '../fixtures/fetch';
import { installWebCallPortsForTest } from '../helpers/call-ports';
import { renderWithApp } from '../helpers/render';

test('creating a room from the room-client start screen sends its button', async () => {
  const { calls } = stubFetch({
    '/api/pow-challenge': { body: { ok: true, required: false } },
    'POST /api/rooms': { status: 503, body: { ok: false } }
  });
  const { pinia } = await renderWithApp(StartRoomScreen);
  await installWebCallPortsForTest();
  useCallPageStore(pinia).screen = 'start';
  await userEvent.type(await screen.findByRole('textbox', { name: 'Ваше имя' }), 'Ада');
  await userEvent.click(screen.getByRole('button', { name: 'Сохранить имя' }));
  await userEvent.click(screen.getByRole('button', { name: 'Создать комнату' }));
  await vi.waitFor(() =>
    expect(calls.find(({ url }) => url === '/api/rooms')?.body).toMatchObject({ button: 'room_start', isStatic: false })
  );
});
