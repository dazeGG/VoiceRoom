import { fireEvent, render, screen } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { expect, test, vi } from 'vitest';
import { defineComponent, h, nextTick, ref } from 'vue';
import { Dialog as UiDialog, Toast } from '@voiceroom/ui-kit/components';
import type { ToastItem } from '@voiceroom/ui-kit/toast';

function hostWith(onClosed: () => void, toasts: ToastItem[] = []) {
  return defineComponent({
    setup() {
      const open = ref(false);
      function close(): void {
        open.value = false;
        onClosed();
      }
      return () => [
        h('button', { type: 'button', onClick: () => (open.value = true) }, 'Open'),
        h(UiDialog, { open: open.value, title: 'Настройки', onClose: close }, () => [
          h('input', { 'aria-label': 'first' }),
          h('button', { type: 'button' }, 'last')
        ]),
        ...(toasts.length > 0 ? [h(Toast, { toasts, onDismiss: () => {} })] : [])
      ];
    }
  });
}

async function openDialog(toasts: ToastItem[] = []) {
  const onClosed = vi.fn();
  render(hostWith(onClosed, toasts));
  const opener = screen.getByRole('button', { name: 'Open' });
  await userEvent.click(opener);
  const dialog = await screen.findByRole('dialog', { name: 'Настройки' });
  return { onClosed, opener, dialog };
}

test('focus starts on the close button and Tab wraps inside the dialog', async () => {
  const { dialog } = await openDialog();
  const close = screen.getByRole('button', { name: 'Закрыть' });
  await vi.waitFor(() => expect(document.activeElement).toBe(close));

  await userEvent.tab();
  expect(document.activeElement).toBe(screen.getByLabelText('first'));
  await userEvent.tab();
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'last' }));
  await userEvent.tab();
  expect(document.activeElement).toBe(close);
  await userEvent.tab({ shift: true });
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'last' }));
  expect(dialog.contains(document.activeElement)).toBe(true);
});

test('Escape closes and focus returns to the opener', async () => {
  const { onClosed, opener } = await openDialog();
  await userEvent.keyboard('{Escape}');

  expect(onClosed).toHaveBeenCalledTimes(1);
  await vi.waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  await vi.waitFor(() => expect(document.activeElement).toBe(opener));
});

test('the localized close button closes the dialog', async () => {
  const { onClosed } = await openDialog();
  await userEvent.click(screen.getByRole('button', { name: 'Закрыть' }));
  expect(onClosed).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole('dialog')).toBeNull();
});

test('the dialog exposes its description, size and footer with the close button hidden', async () => {
  render(UiDialog, {
    props: {
      open: true,
      title: 'Настройки',
      description: 'Настройки звонка',
      size: 'xxl',
      closable: false,
      onClose: vi.fn()
    },
    slots: { footer: () => h('button', { type: 'button' }, 'Сохранить') }
  });

  const dialog = await screen.findByRole('dialog', { name: 'Настройки', description: 'Настройки звонка' });
  expect(dialog.classList.contains('ui-dialog--xxl')).toBe(true);
  expect(dialog.contains(screen.getByRole('button', { name: 'Сохранить' }))).toBe(true);
  expect(screen.queryByRole('button', { name: 'Закрыть' })).toBeNull();
});

test('a press outside the card closes, a press inside does not', async () => {
  const { onClosed, dialog } = await openDialog();
  await userEvent.click(dialog);
  expect(onClosed).not.toHaveBeenCalled();

  const overlay = dialog.parentElement;
  if (!overlay) throw new Error('dialog has no overlay');
  // jsdom has no stylesheet, so the body lock's pointer-events: none is not undone by our CSS.
  await userEvent.setup({ pointerEventsCheck: 0 }).click(overlay);
  expect(onClosed).toHaveBeenCalledTimes(1);
});

test('a press on a toast raised over the dialog does not close it', async () => {
  const onAction = vi.fn();
  const { onClosed } = await openDialog([
    { id: 't1', message: 'Сохранено', actions: [{ label: 'Отменить', onClick: onAction }] }
  ]);

  // Same jsdom limit as above: the press itself is what is under test.
  await userEvent
    .setup({ pointerEventsCheck: 0 })
    .click(screen.getByRole('button', { name: 'Отменить', hidden: true }));

  expect(onAction).toHaveBeenCalledWith('t1');
  expect(onClosed).not.toHaveBeenCalled();
  expect(screen.getByRole('dialog')).toBeTruthy();
});

test.each([false, true])(
  'the panel exposes the right modality and preserves the trigger (modal: %s)',
  async (modal) => {
    const outsideAction = vi.fn();
    const Host = defineComponent(() => {
      const open = ref(false);
      return () => [
        h('button', { onClick: () => (open.value = !open.value) }, 'Чат'),
        h('button', { onClick: outsideAction }, 'Следующее действие'),
        h(
          UiDialog,
          { open: open.value, title: 'Чат встречи', layout: 'panel', modal, onClose: () => (open.value = false) },
          () => h('input', { 'aria-label': 'Сообщение' })
        )
      ];
    });
    const { container } = render(Host);
    const trigger = screen.getByRole('button', { name: 'Чат' });
    await userEvent.click(trigger);
    const panel = await screen.findByRole('dialog', { name: 'Чат встречи' });
    expect(container.contains(panel)).toBe(!modal);
    expect(panel.getAttribute('aria-modal')).toBe(modal ? 'true' : null);

    if (!modal) {
      const close = screen.getByRole('button', { name: 'Закрыть' });
      await vi.waitFor(() => expect(document.activeElement).toBe(close));
      await userEvent.tab({ shift: true });
      expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Следующее действие' }));
      await userEvent.click(screen.getByRole('button', { name: 'Следующее действие' }));
      await userEvent.keyboard('{Escape}');
      expect(outsideAction).toHaveBeenCalledOnce();
      expect(screen.getByRole('dialog')).toBe(panel);
    }

    await userEvent.click(screen.getByRole('textbox', { name: 'Сообщение' }));
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).toBeNull();
    await vi.waitFor(() => expect(document.activeElement).toBe(trigger));
  }
);

test('a flush dialog keeps its named title and close button and takes the flush chrome', async () => {
  const onClose = vi.fn();
  render(UiDialog, { props: { open: true, title: 'Настройки', trim: 'flush', size: 'xl', onClose } });
  const dialog = await screen.findByRole('dialog', { name: 'Настройки' });
  expect(dialog.classList.contains('ui-dialog--flush')).toBe(true);
  await userEvent.click(screen.getByRole('button', { name: 'Закрыть' }));
  expect(onClose).toHaveBeenCalledOnce();
});

function renderSheet(props: Record<string, unknown> = {}) {
  const onClose = vi.fn();
  render(UiDialog, { props: { open: true, title: 'Вложение', layout: 'sheet', onClose, ...props } });
  return onClose;
}

async function pull(target: Element, distance: number) {
  const base = { pointerId: 1, pointerType: 'touch', isPrimary: true, button: 0 };
  await fireEvent.pointerDown(target, { ...base, clientY: 100 });
  await fireEvent.pointerMove(target, { ...base, clientY: 100 + distance });
  await fireEvent.pointerUp(target, { ...base, clientY: 100 + distance });
}

test('a sheet keeps the title and Escape semantics of a dialog', async () => {
  const onClose = renderSheet();
  const dialog = await screen.findByRole('dialog', { name: 'Вложение' });
  expect(dialog.getAttribute('aria-modal')).toBe('true');
  await userEvent.keyboard('{Escape}');
  expect(onClose).toHaveBeenCalledOnce();
});

test('dragging the sheet header down past 80px closes it, less snaps back', async () => {
  const onClose = renderSheet();
  const dialog = await screen.findByRole('dialog');
  const title = screen.getByRole('heading', { name: 'Вложение' });
  await pull(title, 80);
  expect(onClose).not.toHaveBeenCalled();
  expect(dialog.style.transform).toBe('');
  await pull(title, 81);
  expect(onClose).toHaveBeenCalledOnce();
});

test('a sheet that cannot be closed does not follow the finger', async () => {
  const onClose = renderSheet({ closeDisabled: true, trim: 'bare' });
  await screen.findByRole('dialog', { name: 'Вложение' });
  await pull(screen.getByRole('heading', { name: 'Вложение', hidden: true }), 200);
  expect(onClose).not.toHaveBeenCalled();
});

test('an animated close releases focus immediately and removes the dialog without an end event', async () => {
  const { opener, dialog, onClosed } = await openDialog();
  const overlay = dialog.parentElement;
  if (!overlay) throw new Error('dialog has no overlay');
  overlay.style.transitionDuration = '120ms';
  vi.useFakeTimers();
  try {
    await fireEvent.keyDown(dialog, { key: 'Escape' });
    await nextTick();
    expect(document.activeElement).toBe(opener);
    expect(overlay.hasAttribute('inert')).toBe(true);
    expect(dialog.isConnected).toBe(true);

    await fireEvent.keyDown(opener, { key: 'Escape' });
    expect(onClosed).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(200);
    expect(dialog.isConnected).toBe(false);
    expect(document.activeElement).toBe(opener);
  } finally {
    vi.useRealTimers();
  }
});

test('reopening a leaving dialog cancels removal and moves focus back inside', async () => {
  const { opener, dialog } = await openDialog();
  const overlay = dialog.parentElement;
  if (!overlay) throw new Error('dialog has no overlay');
  overlay.style.transitionDuration = '120ms';
  vi.useFakeTimers();
  try {
    await fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(dialog.isConnected).toBe(true);

    await fireEvent.click(opener);
    await vi.advanceTimersByTimeAsync(200);
    expect(screen.getByRole('dialog')).toBe(dialog);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Закрыть' }));
  } finally {
    vi.useRealTimers();
  }
});

test('a sheet drag keeps its downward release until the slide has finished', async () => {
  const onClose = renderSheet();
  const dialog = await screen.findByRole('dialog');
  const css = document.createElement('style');
  css.textContent = '.ui-dialog--sheet { transition-duration: 200ms; }';
  document.head.append(css);
  vi.useFakeTimers();
  try {
    await pull(screen.getByRole('heading', { name: 'Вложение' }), 100);
    expect(dialog.style.transform).toBe('translateY(100%)');
    expect(onClose).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(250);
    expect(onClose).toHaveBeenCalledOnce();
  } finally {
    css.remove();
    vi.useRealTimers();
  }
});

test.each([true, false])(
  'closing a nested dialog returns focus to the parent (kept mounted: %s)',
  async (keepMounted) => {
    render(
      defineComponent(() => {
        const open = ref(false);
        return () =>
          h(UiDialog, { open: true, title: 'Outer dialog' }, () => [
            h('button', { type: 'button', onClick: () => (open.value = true) }, 'Open nested'),
            keepMounted || open.value
              ? h(UiDialog, {
                  open: open.value,
                  title: 'Nested dialog',
                  layer: 'nested',
                  onClose: () => (open.value = false)
                })
              : null
          ]);
      })
    );
    const opener = await screen.findByRole('button', { name: 'Open nested' });
    await userEvent.click(opener);
    const nested = await screen.findByRole('dialog', { name: 'Nested dialog' });
    if (nested.parentElement) nested.parentElement.style.transitionDuration = '120ms';
    await userEvent.keyboard('{Escape}');
    expect(document.activeElement).toBe(opener);
    expect(nested.isConnected).toBe(keepMounted);
    expect(screen.getByRole('dialog', { name: 'Outer dialog' })).toBeTruthy();
  }
);

test('a press beside the card can be told not to close the dialog', async () => {
  const onClose = vi.fn();
  render(UiDialog, { props: { open: true, title: 'Приглашение', outsideClose: false, onClose } });
  await screen.findByRole('dialog', { name: 'Приглашение' });
  await new Promise((resolve) => setTimeout(resolve));

  await fireEvent.pointerDown(document.body);
  expect(onClose).not.toHaveBeenCalled();
  await userEvent.keyboard('{Escape}');
  expect(onClose).toHaveBeenCalledTimes(1);
});

test('a held cross is unavailable and shows how long it stays so', async () => {
  const onClose = vi.fn();
  const view = render(UiDialog, {
    props: { open: true, title: 'Приглашение', trim: 'spotlight', closeDisabled: true, closeHoldMs: 3000, onClose }
  });
  const close = await screen.findByRole('button', { name: 'Закрыть' });
  expect(screen.getByRole('dialog', { name: 'Приглашение' })).toBeTruthy();
  expect(close.hasAttribute('disabled')).toBe(true);
  expect(close.querySelector('.ui-dialog__hold')?.getAttribute('style')).toContain('3000ms');
  await userEvent.keyboard('{Escape}');
  expect(onClose).not.toHaveBeenCalled();

  await view.rerender({ closeDisabled: false, closeHoldMs: undefined });
  expect(close.hasAttribute('disabled')).toBe(false);
  expect(close.querySelector('.ui-dialog__hold')).toBeNull();
});
