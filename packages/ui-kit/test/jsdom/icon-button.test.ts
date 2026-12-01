import { render, screen } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, test, vi } from 'vitest';
import { defineComponent, h, useTemplateRef } from 'vue';
import { IconButton } from '@voiceroom/ui-kit/components';
import { stubOverlayDom } from '../../../../apps/web/test/helpers/overlay-dom';

beforeEach(stubOverlayDom);

test('an icon button has its required accessible label and forwards its click', async () => {
  const onclick = vi.fn();
  render(IconButton, { props: { label: 'Закрыть', size: 20, pill: true }, attrs: { onClick: onclick } });
  const button = screen.getByRole('button', { name: 'Закрыть' });
  expect(button.getAttribute('aria-label')).toBe('Закрыть');
  expect(button.hasAttribute('title')).toBe(false);
  expect(button.getAttribute('type')).toBe('button');
  expect(button.classList.contains('ui-icon-button--size-20')).toBe(true);
  await userEvent.click(button);
  expect(onclick).toHaveBeenCalledTimes(1);
});

test('keyboard focus shows a tooltip with the same label and Escape closes it', async () => {
  render(IconButton, { props: { label: 'Выключить микрофон', shortcut: ['Ctrl', 'M'] } });
  const button = screen.getByRole('button', { name: 'Выключить микрофон' });
  expect(screen.queryByRole('tooltip')).toBeNull();
  await userEvent.tab();
  expect(document.activeElement).toBe(button);
  const tooltip = await screen.findByRole('tooltip', { name: 'Выключить микрофон' });
  expect(button.getAttribute('aria-describedby')).toBe(tooltip.id);
  expect(Array.from(document.querySelectorAll('kbd'), (key) => key.textContent)).toEqual(['Ctrl', 'M']);
  await userEvent.keyboard('{Escape}');
  await vi.waitFor(() => expect(screen.queryByRole('tooltip')).toBeNull());
  expect(document.activeElement).toBe(button);
});

test('tooltip false keeps the labelled button and click handler without a tooltip', async () => {
  const onclick = vi.fn();
  render(IconButton, { props: { label: 'Закрыть', tooltip: false }, attrs: { onClick: onclick } });
  const button = screen.getByRole('button', { name: 'Закрыть' });
  await userEvent.tab();
  expect(document.activeElement).toBe(button);
  expect(screen.queryByRole('tooltip')).toBeNull();
  expect(button.hasAttribute('aria-describedby')).toBe(false);
  await userEvent.click(button);
  expect(onclick).toHaveBeenCalledTimes(1);
});

test('a header icon button can open its tooltip below the trigger', async () => {
  render(IconButton, { props: { label: 'Свернуть боковую панель', tooltipSide: 'bottom' } });
  await userEvent.tab();
  const tooltip = await screen.findByRole('tooltip', { name: 'Свернуть боковую панель' });
  await vi.waitFor(() => expect(tooltip.closest('[data-side]')?.getAttribute('data-side')).toBe('bottom'));
});

test('pressed and expanded states reach the actual button', () => {
  render(IconButton, {
    props: { label: 'Открыть меню' },
    attrs: { 'aria-pressed': true, 'aria-expanded': true }
  });
  const button = screen.getByRole('button', { name: 'Открыть меню', pressed: true, expanded: true });
  expect(button.getAttribute('aria-pressed')).toBe('true');
  expect(button.getAttribute('aria-expanded')).toBe('true');
});

test('a disabled icon button ignores pointer and keyboard input', async () => {
  const onclick = vi.fn();
  render(IconButton, { props: { label: 'Закрыть', disabled: true }, attrs: { onClick: onclick } });
  const button = screen.getByRole('button', { name: 'Закрыть' });
  expect(button).toHaveProperty('disabled', true);
  await userEvent.click(button);
  await userEvent.tab();
  expect(document.activeElement).not.toBe(button);
  expect(onclick).not.toHaveBeenCalled();
});

test('an action description is visible on hover and focus and included in the accessible name once', async () => {
  const description = 'Не в сети. Звонок придёт уведомлением';
  const view = render(IconButton, { props: { label: 'Позвонить', tooltipDescription: description } });
  const button = screen.getByRole('button', { name: `Позвонить. ${description}`, description: '' });
  const user = userEvent.setup();
  await user.hover(button);
  expect(await screen.findByText(description, { ignore: '[role="tooltip"]' })).toBeTruthy();
  expect(button.hasAttribute('aria-describedby')).toBe(false);
  await user.unhover(button);
  await user.tab();
  expect(document.activeElement).toBe(button);

  const roomHint = 'Вы покинете «Вечерний созвон с друзьями и длинным названием»';
  await view.rerender({ tooltipDescription: roomHint });
  expect(await screen.findByText(roomHint, { ignore: '[role="tooltip"]' })).toBeTruthy();
  expect(screen.getByRole('button', { name: `Позвонить. ${roomHint}`, description: '' })).toBe(button);
});

test('the solid danger action supports keyboard activation and becomes inert when disabled', async () => {
  const onClick = vi.fn();
  const view = render(IconButton, {
    props: { label: 'Завершить', size: 44, variant: 'danger-solid', tooltip: false },
    attrs: { onClick }
  });
  const user = userEvent.setup();
  const button = screen.getByRole('button', { name: 'Завершить' });
  await user.tab();
  expect(document.activeElement).toBe(button);
  await user.keyboard('{Enter}');
  expect(onClick).toHaveBeenCalledOnce();
  await view.rerender({ disabled: true });
  await user.click(button);
  expect(button).toHaveProperty('disabled', true);
  expect(onClick).toHaveBeenCalledOnce();
});

test('an icon button exposes its control, so a caller can return focus to it, with or without a tooltip', async () => {
  for (const tooltip of [true, false]) {
    const Host = defineComponent({
      setup() {
        const button = useTemplateRef<{ control: HTMLElement | null }>('button');
        return () =>
          h('div', [
            h(IconButton, { ref: 'button', label: `Изменить ${tooltip}`, tooltip }),
            h('button', { onClick: () => button.value?.control?.focus() }, `Вернуть ${tooltip}`)
          ]);
      }
    });
    const view = render(Host);
    await userEvent.click(screen.getByRole('button', { name: `Вернуть ${tooltip}` }));
    expect(document.activeElement).toBe(screen.getByRole('button', { name: `Изменить ${tooltip}` }));
    view.unmount();
  }
});
