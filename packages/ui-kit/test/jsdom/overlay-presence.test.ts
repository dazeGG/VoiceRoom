import { fireEvent, render, screen } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test, vi } from 'vitest';
import { defineComponent, h, nextTick, ref, shallowRef } from 'vue';
import { Button, ContextMenu, Dialog, MenuItem, OverlayPresence, Popover } from '@voiceroom/ui-kit/components';
import { settle, stubOverlayDom } from '../../../../apps/web/test/helpers/overlay-dom';

stubOverlayDom();

interface Subject {
  name: string;
}

// jsdom has no stylesheet: give the panels the motion the kit styles would.
const css = document.createElement('style');
function animate(): void {
  css.textContent =
    '.ui-overlay { transition-duration: 120ms; } .ui-menu--panel { animation-name: kit; animation-duration: 120ms; }';
  document.head.append(css);
}
afterEach(() => {
  css.remove();
  vi.useRealTimers();
});

// Reading a cleared subject throws, as `subject.name` in a template would.
function nameOf(subject: Subject | null): string {
  if (!subject) throw new Error('read a cleared subject');
  return subject.name;
}
const body = (subject: Subject | null) => h('p', `Пишет ${nameOf(subject)}`);

function dialogHost(withPresence: boolean) {
  const subject = shallowRef<Subject | null>(null);
  const reads = vi.fn();
  const window = () =>
    h(
      Dialog,
      {
        open: subject.value !== null,
        title: subject.value ? `Профиль ${subject.value.name}` : 'Пусто',
        onClose: () => (subject.value = null)
      },
      {
        default: () => (reads(), body(subject.value)),
        footer: () => h('span', `Подпись ${nameOf(subject.value)}`)
      }
    );
  const plain = () =>
    h(
      Dialog,
      { open: true, title: `Профиль ${nameOf(subject.value)}`, onClose: () => (subject.value = null) },
      { default: () => (reads(), body(subject.value)) }
    );
  const Host = defineComponent(() => () => [
    h('button', { onClick: () => (subject.value = { name: 'Алиса' }) }, 'Алиса'),
    h('button', { onClick: () => (subject.value = { name: 'Борис' }) }, 'Борис'),
    withPresence ? h(OverlayPresence, { show: subject.value !== null }, { default: plain }) : window()
  ]);
  return { Host, subject, reads };
}

async function openFrom(name: string) {
  await userEvent.click(screen.getByRole('button', { name }));
  const dialog = await screen.findByRole('dialog', { name: `Профиль ${name}` });
  await settle();
  return dialog;
}

test.each([false, true])(
  'a leaving dialog keeps its content without reading the cleared subject (presence: %s)',
  async (withPresence) => {
    const { Host, subject, reads } = dialogHost(withPresence);
    render(Host);
    const opener = screen.getByRole('button', { name: 'Алиса' });
    const dialog = await openFrom('Алиса');
    const shown = dialog.textContent;
    animate();
    vi.useFakeTimers();
    reads.mockClear();

    subject.value = null;
    await vi.advanceTimersByTimeAsync(10);

    expect(dialog.isConnected).toBe(true);
    expect(dialog.textContent).toBe(shown);
    expect(reads).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(opener);
    expect(dialog.parentElement?.hasAttribute('inert')).toBe(true);
    await vi.advanceTimersByTimeAsync(250);
    expect(dialog.isConnected).toBe(false);
    expect(document.activeElement).toBe(opener);
  }
);

test.each([false, true])('reopening during the exit shows the new subject (presence: %s)', async (withPresence) => {
  const { Host, subject } = dialogHost(withPresence);
  render(Host);
  await openFrom('Алиса');
  animate();
  vi.useFakeTimers();
  subject.value = null;
  await nextTick();
  await fireEvent.click(screen.getByRole('button', { name: 'Борис', hidden: true }));
  await vi.advanceTimersByTimeAsync(250);

  const dialog = screen.getByRole('dialog', { name: 'Профиль Борис' });
  expect(dialog.textContent).toContain('Пишет Борис');
  expect(screen.queryByText('Пишет Алиса')).toBeNull();
  expect(dialog.contains(document.activeElement)).toBe(true);

  subject.value = { name: 'Вера' };
  await nextTick();
  expect(screen.getByRole('dialog', { name: 'Профиль Вера' }).textContent).toContain('Пишет Вера');
});

test.each([false, true])(
  'a leaving context menu keeps its items without reading the cleared subject (presence: %s)',
  async (withPresence) => {
    const subject = shallowRef<Subject | null>({ name: 'Алиса' });
    const menu = () =>
      h(
        ContextMenu,
        {
          open: subject.value !== null,
          x: 10,
          y: 10,
          ariaLabel: `Меню ${subject.value?.name}`,
          onClose: () => (subject.value = null)
        },
        { default: () => h(MenuItem, { label: `Написать ${nameOf(subject.value)}` }) }
      );
    render(
      defineComponent(
        () => () => (withPresence ? h(OverlayPresence, { show: subject.value !== null }, { default: menu }) : menu())
      )
    );
    const panel = await screen.findByRole('menu', { name: 'Меню Алиса' });
    await settle();
    animate();
    vi.useFakeTimers();

    subject.value = null;
    await vi.advanceTimersByTimeAsync(10);

    expect(panel.isConnected).toBe(true);
    expect(panel.textContent).toContain('Написать Алиса');
    expect(panel.getAttribute('aria-label')).toBe('Меню Алиса');
    expect(panel.hasAttribute('inert')).toBe(true);
    await vi.advanceTimersByTimeAsync(400);
    expect(panel.isConnected).toBe(false);
  }
);

test('a context menu returns focus when its exit starts', async () => {
  const opener = document.createElement('button');
  document.body.append(opener);
  const open = ref(true);
  render(
    defineComponent(
      () => () =>
        h(
          ContextMenu,
          { open: open.value, x: 10, y: 10, ariaLabel: 'Меню', restoreFocus: opener },
          { default: () => h(MenuItem, { label: 'Пункт' }) }
        )
    )
  );
  await screen.findByRole('menu');
  await settle();
  animate();
  open.value = false;
  await nextTick();
  expect(document.activeElement).toBe(opener);
  opener.remove();
});

test('without motion the content goes at once', async () => {
  const { Host, subject } = dialogHost(true);
  render(Host);
  const dialog = await openFrom('Алиса');
  subject.value = null;
  await nextTick();
  expect(dialog.isConnected).toBe(false);
});

test('content with no kit overlay goes at once', async () => {
  const show = ref(true);
  render(defineComponent(() => () => h(OverlayPresence, { show: show.value }, { default: () => h('p', 'Текст') })));
  animate();
  show.value = false;
  await nextTick();
  expect(screen.queryByText('Текст')).toBeNull();
});

test('a key inside the slot still remounts for a new subject', async () => {
  const name = ref('Алиса');
  render(
    defineComponent(
      () => () =>
        h(
          OverlayPresence,
          { show: true },
          { default: () => h(Dialog, { key: name.value, open: true, title: name.value }) }
        )
    )
  );
  const first = await screen.findByRole('dialog', { name: 'Алиса' });
  name.value = 'Борис';
  await nextTick();
  expect(first.isConnected).toBe(false);
  expect(await screen.findByRole('dialog', { name: 'Борис' })).toBeTruthy();
});

test('nested presences and dialogs leave together and focus returns to the first opener', async () => {
  const outer = ref(false);
  const inner = ref(false);
  const Host = defineComponent(() => () => [
    h('button', { onClick: () => (outer.value = true) }, 'Открыть'),
    h(
      OverlayPresence,
      { show: outer.value },
      {
        default: () =>
          h(Dialog, { open: true, title: 'Внешний' }, () => [
            h('button', { onClick: () => (inner.value = true) }, 'Ещё'),
            h(
              OverlayPresence,
              { show: inner.value },
              { default: () => h(Dialog, { open: true, title: 'Внутренний', layer: 'nested' }) }
            )
          ])
      }
    )
  ]);
  render(Host);
  const opener = screen.getByRole('button', { name: 'Открыть' });
  await userEvent.click(opener);
  await userEvent.click(await screen.findByRole('button', { name: 'Ещё' }));
  const nested = await screen.findByRole('dialog', { name: 'Внутренний' });
  await settle();
  const parent = screen.getByRole('dialog', { name: 'Внешний', hidden: true });
  // jsdom ignores `inert`; a browser refuses to focus this button inside the leaving window.
  screen.getByRole('button', { name: 'Ещё', hidden: true }).focus = () => {};
  animate();
  vi.useFakeTimers();

  outer.value = false;
  await vi.advanceTimersByTimeAsync(10);

  expect(nested.parentElement?.hasAttribute('inert')).toBe(true);
  expect(parent.parentElement?.hasAttribute('inert')).toBe(true);
  expect(document.activeElement).toBe(opener);
  await vi.advanceTimersByTimeAsync(300);
  expect(nested.isConnected).toBe(false);
  expect(parent.isConnected).toBe(false);
  expect(document.activeElement).toBe(opener);
});

test('a leaving popover keeps its label and look', async () => {
  const subject = shallowRef<Subject | null>({ name: 'Алиса' });
  render(
    defineComponent(
      () => () =>
        h(
          Popover,
          {
            open: subject.value !== null,
            ariaLabel: subject.value?.name ?? 'Пусто',
            panelClass: subject.value ? 'filled' : 'empty',
            keepContentMounted: true
          },
          { trigger: () => h('button', 'Ещё'), content: () => h('p', `Пишет ${subject.value?.name ?? 'никто'}`) }
        )
    )
  );
  const panel = await screen.findByRole('menu', { name: 'Алиса' });
  css.textContent = '.popover__panel { animation-name: kit; animation-duration: 120ms; }';
  document.head.append(css);
  vi.useFakeTimers();
  subject.value = null;
  await vi.advanceTimersByTimeAsync(10);
  expect(panel.textContent).toContain('Пишет Алиса');
  expect(panel.getAttribute('aria-label')).toBe('Алиса');
  expect(panel.classList.contains('filled')).toBe(true);
  // Closed and hidden, a kept panel follows its caller again.
  await vi.advanceTimersByTimeAsync(300);
  expect(panel.textContent).toContain('Пишет никто');
});

test.each([false, true])(
  'components inside a leaving window do not re-render on their own (presence: %s)',
  async (withPresence) => {
    const subject = shallowRef<Subject | null>({ name: 'Алиса' });
    const open = ref(true);
    const errors = vi.fn();
    // A nested slot: the button renders it and subscribes to the subject itself.
    const window = () =>
      h(Dialog, { open: open.value, title: 'Окно' }, () => h(Button, null, () => `Писать ${nameOf(subject.value)}`));
    render(
      defineComponent(
        () => () => (withPresence ? h(OverlayPresence, { show: open.value }, { default: window }) : window())
      ),
      { global: { config: { errorHandler: errors } } }
    );
    const button = await screen.findByRole('button', { name: 'Писать Алиса' });
    animate();
    vi.useFakeTimers();

    subject.value = null;
    open.value = false;
    await vi.advanceTimersByTimeAsync(10);
    expect(errors).not.toHaveBeenCalled();
    expect(button.textContent).toBe('Писать Алиса');

    subject.value = { name: 'Борис' };
    open.value = true;
    await vi.advanceTimersByTimeAsync(10);
    expect(screen.getByRole('button', { name: 'Писать Борис' })).toBeTruthy();
    subject.value = { name: 'Вера' };
    await nextTick();
    expect(screen.getByRole('button', { name: 'Писать Вера' })).toBeTruthy();
  }
);

test('a component that missed a change while leaving catches up on reopen', async () => {
  const count = ref(1);
  const open = ref(true);
  const Own = defineComponent(() => () => h('p', `Счёт ${count.value}`));
  render(defineComponent(() => () => h(Dialog, { open: open.value, title: 'Окно' }, () => h(Own))));
  await screen.findByRole('dialog');
  animate();
  vi.useFakeTimers();
  open.value = false;
  await vi.advanceTimersByTimeAsync(10);
  count.value = 2;
  await nextTick();
  expect(screen.getByText('Счёт 1')).toBeTruthy();
  open.value = true;
  await vi.advanceTimersByTimeAsync(10);
  expect(screen.getByText('Счёт 2')).toBeTruthy();
});
