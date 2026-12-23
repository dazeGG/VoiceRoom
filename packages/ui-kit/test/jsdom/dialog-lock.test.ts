import { render, screen } from '@testing-library/vue';
import { expect, test, vi } from 'vitest';
import { defineComponent, h } from 'vue';
import { AlertDialog, Dialog } from '@voiceroom/ui-kit/components';

const confirmation = { open: true, title: 'Подтверждение', description: 'Точно?', confirmLabel: 'Да' };

function overlayOf(element: HTMLElement): Element {
  const overlay = element.closest('[data-vr-part="dialog-overlay"]');
  if (!overlay) throw new Error('The dialog has no overlay');
  return overlay;
}

test('a dialog names its card and overlay, and `locked` marks the overlay', async () => {
  const props = { open: true, title: 'Настройки' };
  const view = render(Dialog, { props });
  const dialog = await screen.findByRole('dialog');
  expect(dialog.getAttribute('data-vr-part')).toBe('dialog');
  expect(overlayOf(dialog).hasAttribute('data-vr-locked')).toBe(false);

  await view.rerender({ ...props, locked: true });
  expect(overlayOf(dialog).getAttribute('data-vr-locked')).toBe('');
});

test('dialogs opened from inside a locked dialog are locked too', async () => {
  render(
    defineComponent(
      () => () =>
        h(Dialog, { open: true, locked: true, title: 'Настройки' }, () => [
          h(Dialog, { open: true, title: 'Коды' }),
          h(AlertDialog, confirmation)
        ])
    )
  );
  // Stacked modals hide each other from the accessibility tree, so count the overlays themselves.
  await vi.waitFor(() => expect(document.querySelectorAll('[data-vr-part="dialog-overlay"]')).toHaveLength(3));
  const overlays = [...document.querySelectorAll('[data-vr-part="dialog-overlay"]')];
  expect(overlays.every((overlay) => overlay.hasAttribute('data-vr-locked'))).toBe(true);
});

test('a confirmation is locked only when it or its dialog asks', async () => {
  const view = render(AlertDialog, { props: confirmation });
  const alert = await screen.findByRole('alertdialog');
  expect(alert.getAttribute('data-vr-part')).toBe('dialog');
  expect(overlayOf(alert).hasAttribute('data-vr-locked')).toBe(false);
  await view.rerender({ ...confirmation, locked: true });
  expect(overlayOf(alert).hasAttribute('data-vr-locked')).toBe(true);
});
