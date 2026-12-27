import { fireEvent, render, screen, waitFor, within } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { expect, test, vi } from 'vitest';
import { defineComponent, h, ref } from 'vue';
import { Dialog, DropdownMenu, MenuCheckboxItem, MenuItem, MenuSub } from '@voiceroom/ui-kit/components';
import { stubOverlayDom } from '../../../../apps/web/test/helpers/overlay-dom';

stubOverlayDom();

function renderMenu(checkable = true) {
  const onSelect = vi.fn();
  render(
    defineComponent(() => {
      const checked = ref<boolean | 'indeterminate'>(false);
      return () =>
        h(
          DropdownMenu,
          { ariaLabel: 'Действия' },
          {
            trigger: () => h('button', { type: 'button' }, 'Открыть'),
            content: () => [
              h(MenuItem, { label: 'Копировать' }),
              h(MenuItem, { label: 'Пригласить', onSelect }),
              checkable
                ? h(MenuCheckboxItem, {
                    label: 'Отключить звук',
                    modelValue: checked.value,
                    'onUpdate:modelValue': (value: boolean | 'indeterminate') => (checked.value = value),
                    onSelect: (event: Event) => event.preventDefault()
                  })
                : null,
              h(
                MenuSub,
                { label: 'Уведомления' },
                {
                  default: () =>
                    h(MenuItem, { label: 'Только упоминания', onSelect: (event: Event) => event.preventDefault() })
                }
              )
            ]
          }
        );
    })
  );
  return { onSelect, trigger: screen.getByRole('button', { name: 'Открыть' }) };
}

test('the trigger opens a labelled menu and Escape gives focus back to it', async () => {
  const { trigger } = renderMenu();
  await userEvent.click(trigger);
  expect(await screen.findByRole('menu', { name: 'Действия' })).toBeTruthy();
  expect(trigger.getAttribute('aria-expanded')).toBe('true');
  await userEvent.keyboard('{Escape}');
  await waitFor(() => expect(document.activeElement).toBe(trigger));
  expect(screen.queryByRole('menu')).toBeNull();
  expect(trigger.getAttribute('aria-expanded')).toBe('false');
});

test.each([true, false])('arrows and Enter select an action and close the menu (checkable: %s)', async (checkable) => {
  const { onSelect } = renderMenu(checkable);
  await userEvent.tab();
  await userEvent.keyboard('{ArrowDown}');
  const first = await screen.findByRole('menuitem', { name: 'Копировать' });
  await waitFor(() => expect(document.activeElement).toBe(first));
  await userEvent.keyboard('{ArrowDown}');
  expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: 'Пригласить' }));
  await userEvent.keyboard('{Enter}');
  expect(onSelect).toHaveBeenCalledOnce();
  await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
});

test('selecting a checkbox changes its accessible checked state', async () => {
  const { trigger } = renderMenu();
  await userEvent.click(trigger);
  const item = await screen.findByRole('menuitemcheckbox', { name: 'Отключить звук', checked: false });
  await userEvent.click(item);
  expect(screen.getByRole('menuitemcheckbox', { name: 'Отключить звук', checked: true })).toBe(item);
});

test.each(['{ArrowLeft}', '{Escape}'])('Right opens the submenu and %s returns to its trigger', async (closeKey) => {
  renderMenu();
  await userEvent.tab();
  await userEvent.keyboard('{ArrowDown}');
  const menu = await screen.findByRole('menu', { name: 'Действия' });
  const row = within(menu).getByRole('menuitem', { name: 'Уведомления' });
  await userEvent.keyboard('{End}');
  expect(document.activeElement).toBe(row);
  await userEvent.keyboard('{ArrowRight}');
  const nested = await screen.findByRole('menuitem', { name: 'Только упоминания' });
  expect(row.getAttribute('aria-expanded')).toBe('true');
  await userEvent.click(nested);
  expect(screen.getByRole('menu', { name: 'Действия' })).toBe(menu);
  await userEvent.keyboard(closeKey);
  await waitFor(() => expect(screen.queryByRole('menuitem', { name: 'Только упоминания' })).toBeNull());
  expect(document.activeElement).toBe(row);
  expect(screen.getByRole('menu', { name: 'Действия' })).toBe(menu);
});

test('a menu in a modal stays inside its focus scope', async () => {
  render(
    defineComponent(
      () => () =>
        h(
          Dialog,
          {
            open: true,
            title: 'Настройки комнаты',
            onClose: vi.fn()
          },
          {
            default: () =>
              h(
                DropdownMenu,
                { ariaLabel: 'Действия участника' },
                {
                  trigger: () => h('button', { type: 'button' }, 'Открыть действия'),
                  content: () =>
                    h(
                      MenuSub,
                      { label: 'Заблокировать' },
                      {
                        default: () => h(MenuItem, { label: 'На час' })
                      }
                    )
                }
              )
          }
        )
    )
  );
  const dialog = await screen.findByRole('dialog', { name: 'Настройки комнаты' });
  const trigger = within(dialog).getByRole('button', { name: 'Открыть действия' });
  trigger.focus();
  await userEvent.keyboard('{ArrowDown}');
  const submenu = await within(dialog).findByRole('menuitem', { name: 'Заблокировать' });
  await waitFor(() => expect(document.activeElement).toBe(submenu));
  await userEvent.keyboard('{ArrowRight}');
  const option = await within(dialog).findByRole('menuitem', { name: 'На час' });
  await waitFor(() => expect(document.activeElement).toBe(option));
});

test('call menu typeahead uses the label and exposes its trailing hint once', async () => {
  const onSelect = vi.fn();
  render(
    defineComponent(
      () => () =>
        h(
          DropdownMenu,
          { ariaLabel: 'Действия' },
          {
            trigger: () => h('button', { type: 'button' }, 'Открыть'),
            content: () => [
              h(MenuItem, { label: 'Написать' }),
              h(MenuItem, { label: 'Позвонить', hint: 'не в сети', shortcut: 'Alt+P', onSelect }),
              h(MenuItem, { label: 'Вернуться в звонок', tone: 'accent' })
            ]
          }
        )
    )
  );

  const user = userEvent.setup();
  await user.tab();
  await user.keyboard('{ArrowDown}');
  const first = await screen.findByRole('menuitem', { name: 'Написать' });
  await waitFor(() => expect(document.activeElement).toBe(first));
  const call = screen.getByRole('menuitem', { name: 'Позвонить', description: 'не в сети' });
  expect(within(call).getByText('не в сети')).toBeTruthy();
  expect(within(call).getByText('Alt+P')).toBeTruthy();
  await user.keyboard('п');
  await waitFor(() => expect(document.activeElement).toBe(call));
  await user.keyboard('{Enter}');
  expect(onSelect).toHaveBeenCalledOnce();
});

test('a closing menu stays for the exit and unmounts without an animation event', async () => {
  const { trigger } = renderMenu();
  await userEvent.click(trigger);
  const menu = await screen.findByRole('menu', { name: 'Действия' });
  const css = document.createElement('style');
  css.textContent = '.ui-menu--leaving { animation-name: test-menu-exit; animation-duration: 120ms; }';
  document.head.append(css);
  vi.useFakeTimers();
  try {
    await fireEvent.keyDown(menu, { key: 'Escape' });
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(menu.isConnected).toBe(true);
    await vi.advanceTimersByTimeAsync(200);
    expect(menu.isConnected).toBe(false);
  } finally {
    css.remove();
    vi.useRealTimers();
  }
});
