import { render, screen } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test, vi } from 'vitest';
import AddFriendDialog from '@/features/home/components/lobby/AddFriendDialog.vue';
import { LOBBY_KEY } from '@/features/home/model/lobby-context';

afterEach(() => {
  Reflect.deleteProperty(navigator, 'clipboard');
});

test('your own login sits in a read-only field whose button copies it', async () => {
  const writeText = vi.fn(() => Promise.resolve());
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
  render(AddFriendDialog, { props: { login: 'daze' }, global: { provide: { [LOBBY_KEY]: {} } } });

  const own = await screen.findByRole('textbox', { name: 'Ваш логин' });
  expect(own).toHaveProperty('value', 'daze');
  expect(own).toHaveProperty('readOnly', true);
  expect(own.getAttribute('aria-describedby')).toBeTruthy();
  expect(screen.getByText('Поделитесь им, чтобы вас нашли.')).toBeTruthy();

  await userEvent.click(screen.getByRole('button', { name: 'Копировать' }));
  expect(writeText).toHaveBeenCalledWith('daze');
  expect(await screen.findByRole('button', { name: 'Скопировано' })).toBeTruthy();
});
