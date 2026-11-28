import { render, screen } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { expect, test } from 'vitest';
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
