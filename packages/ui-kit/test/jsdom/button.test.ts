import { render, screen } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test, vi } from 'vitest';
import { Button } from '@voiceroom/ui-kit/components';
import buttonCss from '../../src/styles/components/_button.scss?inline';

const buttonStyle = document.createElement('style');
buttonStyle.textContent = buttonCss;
afterEach(() => buttonStyle.remove());

test('a button is disabled and does not fire its handler while disabled', async () => {
  const onclick = vi.fn();
  render(Button, { props: { disabled: true }, attrs: { onClick: onclick } });
  const button = screen.getByRole('button');
  expect(button).toHaveProperty('disabled', true);
  await userEvent.click(button);
  expect(onclick).not.toHaveBeenCalled();
});

test('a button reports clicks and defaults to type="button" so it never submits a form', async () => {
  const onclick = vi.fn();
  render(Button, { attrs: { onClick: onclick } });
  const button = screen.getByRole('button');
  expect(button.getAttribute('type')).toBe('button');
  await userEvent.click(button);
  expect(onclick).toHaveBeenCalledTimes(1);
});

test('the small plain button keeps its size and variant classes', () => {
  render(Button, { props: { size: 'sm', variant: 'plain' }, slots: { default: 'Отмена' } });
  const button = screen.getByRole('button', { name: 'Отмена' });
  expect(button.classList.contains('ui-button--size-sm')).toBe(true);
  expect(button.classList.contains('ui-button--plain')).toBe(true);
});

test('a highlighted action keeps its label and activates from the keyboard', async () => {
  document.head.append(buttonStyle);
  const onClick = vi.fn();
  render(Button, {
    props: { variant: 'highlight' },
    attrs: { onClick },
    slots: { default: 'Написать разработчику', icon: '<svg aria-hidden="true"><path stroke="currentColor" /></svg>' }
  });
  const button = screen.getByRole('button', { name: 'Написать разработчику' });
  expect(button.classList.contains('ui-button--highlight')).toBe(true);
  expect(getComputedStyle(button).color).toBe('var(--vr-accent)');
  expect(button.querySelector('path')?.getAttribute('stroke')).toBe('currentColor');
  const user = userEvent.setup();
  await user.tab();
  expect(document.activeElement).toBe(button);
  await user.keyboard('{Enter}');
  expect(onClick).toHaveBeenCalledOnce();
});

test('a dashed pill keeps its dashed border and activates from the keyboard', async () => {
  document.head.append(buttonStyle);
  const onClick = vi.fn();
  render(Button, {
    props: { variant: 'dashed', size: 'xs', pill: true },
    attrs: { onClick },
    slots: { default: 'Примерить шапку' }
  });
  const button = screen.getByRole('button', { name: 'Примерить шапку' });
  expect(getComputedStyle(button).borderTopStyle).toBe('dashed');
  const user = userEvent.setup();
  await user.tab();
  expect(document.activeElement).toBe(button);
  await user.keyboard('{Enter}');
  expect(onClick).toHaveBeenCalledOnce();
});

test('a busy button is announced as busy, replaces its icon and ignores clicks', async () => {
  const onclick = vi.fn();
  const view = render(Button, {
    props: { busy: true },
    attrs: { onClick: onclick },
    slots: { default: 'Создаём…', icon: '<span>Иконка создания</span>' }
  });
  const button = screen.getByRole('button', { name: 'Создаём…' });
  expect(button.getAttribute('aria-busy')).toBe('true');
  expect(button).toHaveProperty('disabled', true);
  expect(button.contains(screen.getByRole('status', { hidden: true }))).toBe(true);
  expect(screen.queryByText('Иконка создания')).toBeNull();
  await userEvent.click(button);
  expect(onclick).not.toHaveBeenCalled();

  await view.rerender({ busy: false });
  expect(button.getAttribute('aria-busy')).not.toBe('true');
  expect(button).toHaveProperty('disabled', false);
  expect(screen.getByText('Иконка создания')).toBeTruthy();
  expect(screen.queryByRole('status', { hidden: true })).toBeNull();
  await userEvent.click(button);
  expect(onclick).toHaveBeenCalledTimes(1);
});

test('a hint is part of the button and its accessible name', () => {
  render(Button, { props: { hint: 'Вы покинете «123»' }, slots: { default: 'Позвонить' } });
  expect(screen.getByRole('button', { name: 'Позвонить Вы покинете «123»' })).toBeTruthy();
});

test('a button used as a link is never underlined', () => {
  document.head.append(buttonStyle);
  render(Button, { props: { href: '/somewhere' }, slots: { default: 'Открыть' } });
  expect(getComputedStyle(screen.getByRole('link', { name: 'Открыть' })).textDecorationLine).toBe('none');
});

test('a tile takes the height of its cell and keeps its label and action', async () => {
  document.head.append(buttonStyle);
  const onClick = vi.fn();
  render(Button, {
    props: { variant: 'dashed', layout: 'tile' },
    attrs: { onClick },
    slots: { default: 'Добавить', icon: '<svg aria-hidden="true" />' }
  });
  const tile = screen.getByRole('button', { name: 'Добавить' });
  expect(getComputedStyle(tile).height).toBe('auto');
  expect(getComputedStyle(tile).flexDirection).toBe('column');
  await userEvent.click(tile);
  expect(onClick).toHaveBeenCalledOnce();
});

test('the gradient action announces its caption and activates through the keyboard', async () => {
  document.head.append(buttonStyle);
  const onClick = vi.fn();
  render(Button, {
    props: { variant: 'gradient', hint: 'Question, idea, or bug' },
    attrs: { onClick },
    slots: { default: 'Message the developer', trailing: '<svg aria-hidden="true" />' }
  });
  const button = screen.getByRole('button', { name: 'Message the developer Question, idea, or bug' });
  expect(getComputedStyle(button).color).toBe('var(--vr-accent-ink)');
  const user = userEvent.setup();
  await user.tab();
  expect(document.activeElement).toBe(button);
  await user.keyboard('{Enter}');
  expect(onClick).toHaveBeenCalledOnce();
});
