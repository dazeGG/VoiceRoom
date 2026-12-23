import { render, screen } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { expect, test, vi } from 'vitest';
import { h } from 'vue';
import { Disclosure } from '@voiceroom/ui-kit/components';

test('a disclosure starts closed, opens its content from the toggle and closes it again', async () => {
  render(Disclosure, { props: { title: 'Общие комнаты', count: 2 }, slots: { default: () => h('p', 'Настолки') } });
  const toggle = screen.getByRole('button', { name: /Общие комнаты/ });
  expect(toggle.getAttribute('aria-expanded')).toBe('false');
  expect(toggle.textContent).toContain('2');
  expect(screen.queryByText('Настолки')).toBeNull();

  await userEvent.click(toggle);
  expect(toggle.getAttribute('aria-expanded')).toBe('true');
  expect(screen.getByText('Настолки')).toBeTruthy();

  await userEvent.click(toggle);
  expect(screen.queryByText('Настолки')).toBeNull();
});

test('a disclosure can start open', () => {
  render(Disclosure, { props: { title: 'Общие друзья', defaultOpen: true }, slots: { default: () => h('p', 'Миша') } });
  expect(screen.getByRole('button', { name: 'Общие друзья' }).getAttribute('aria-expanded')).toBe('true');
  expect(screen.getByText('Миша')).toBeTruthy();
});

test('a note says the state of the hidden part beside its title', () => {
  render(Disclosure, { props: { title: 'Все цвета', note: 'Изменено: 2' } });
  expect(screen.getByRole('button', { name: 'Все цвета Изменено: 2' })).toBeTruthy();
});

test('a bound open state opens the part from outside and reports the toggle', async () => {
  const onUpdate = vi.fn();
  const props = { title: 'Свой CSS', open: false, 'onUpdate:open': onUpdate };
  const view = render(Disclosure, { props, slots: { default: () => h('p', 'Поле') } });
  expect(screen.queryByText('Поле')).toBeNull();

  await view.rerender({ ...props, open: true });
  expect(await screen.findByText('Поле')).toBeTruthy();

  await userEvent.click(screen.getByRole('button', { name: 'Свой CSS' }));
  expect(onUpdate).toHaveBeenLastCalledWith(false);
});
