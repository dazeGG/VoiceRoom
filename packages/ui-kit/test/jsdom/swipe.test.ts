import { fireEvent, render, screen } from '@testing-library/vue';
import { describe, expect, test, vi } from 'vitest';
import { defineComponent, h, nextTick, ref } from 'vue';
import { SwipeActions, SwipeReply } from '@voiceroom/ui-kit/components';

const Icon = defineComponent(() => () => h('svg'));
const touch = { pointerType: 'touch', isPrimary: true, pointerId: 1 };

async function drag(element: Element, from: [number, number], to: [number, number], pointerType = 'touch') {
  const base = { ...touch, pointerType };
  await fireEvent.pointerDown(element, { ...base, clientX: from[0], clientY: from[1] });
  await fireEvent.pointerMove(element, { ...base, clientX: to[0], clientY: to[1] });
  await fireEvent.pointerUp(element, { ...base, clientX: to[0], clientY: to[1] });
}

function mountRow(props: { disabled?: boolean } = {}) {
  const onSelect = vi.fn();
  const onRow = vi.fn();
  const open = ref(false);
  render(
    defineComponent(
      () => () =>
        h(
          SwipeActions,
          {
            ...props,
            actions: [
              { id: 'mute', label: 'Без звука', icon: Icon },
              { id: 'delete', label: 'Удалить', icon: Icon, tone: 'danger' }
            ],
            open: open.value,
            'onUpdate:open': (value: boolean) => (open.value = value),
            onSelect
          },
          () => h('button', { type: 'button', onClick: onRow }, 'Мария')
        )
    )
  );
  const row = screen.getByRole('button', { name: 'Мария' });
  const action = () => screen.queryByRole('button', { name: 'Удалить' });
  const inert = () => action()?.closest('[inert]') !== null;
  return { row, open, onSelect, onRow, action, inert };
}

describe('SwipeActions', () => {
  test('actions are built when a drag starts, not before, and stay after closing', async () => {
    const { row, open, action, inert } = mountRow();
    expect(action()).toBeNull();
    const at = (clientX: number) => ({ ...touch, clientX, clientY: 10 });
    await fireEvent.pointerDown(row, at(300));
    expect(action()).toBeNull();
    await fireEvent.pointerMove(row, at(280));
    // Already there in the first frame of the slide, and inert until it opens.
    expect(action()).toBeTruthy();
    expect(inert()).toBe(true);
    await fireEvent.pointerUp(row, at(280));
    expect(open.value).toBe(false);
    expect(action()).toBeTruthy();
  });

  test('a row opened by its host has its actions', async () => {
    const { open, action, inert } = mountRow();
    open.value = true;
    await nextTick();
    expect(action()).toBeTruthy();
    expect(inert()).toBe(false);
    open.value = false;
    await nextTick();
    expect(inert()).toBe(true);
  });

  test('a drag past 60px opens without clicking the row', async () => {
    const { row, open, onRow, inert } = mountRow();
    await drag(row, [300, 10], [230, 12]);
    await fireEvent.click(row);
    expect(open.value).toBe(true);
    expect(inert()).toBe(false);
    expect(onRow).not.toHaveBeenCalled();
  });

  test('a short drag, a vertical drag, a mouse drag and a disabled row stay closed', async () => {
    const { row, open } = mountRow();
    await drag(row, [300, 10], [250, 10]);
    await drag(row, [300, 10], [200, 200]);
    await drag(row, [300, 10], [100, 10], 'mouse');
    expect(open.value).toBe(false);
  });

  test('disabled ignores the drag', async () => {
    const { row, open } = mountRow({ disabled: true });
    await drag(row, [300, 10], [100, 10]);
    expect(open.value).toBe(false);
  });

  test('selecting emits the id and closes', async () => {
    const { open, onSelect } = mountRow();
    open.value = true;
    await nextTick();
    await fireEvent.click(screen.getByRole('button', { name: 'Удалить' }));
    expect(onSelect).toHaveBeenCalledWith('delete');
    expect(open.value).toBe(false);
  });

  test('a press outside, a scroll or a tap on the open row closes it', async () => {
    const { row, open, onRow } = mountRow();
    for (const close of [
      () => fireEvent.pointerDown(document.body),
      () => fireEvent.scroll(document.body),
      () => fireEvent.click(row)
    ]) {
      open.value = true;
      await nextTick();
      await close();
      expect(open.value).toBe(false);
    }
    expect(onRow).not.toHaveBeenCalled();
    await fireEvent.click(row);
    expect(onRow).toHaveBeenCalledOnce();
  });
});

function mountMessage(props: { disabled?: boolean } = {}) {
  const onTrigger = vi.fn();
  render(SwipeReply, {
    props: { ...props, onTrigger },
    slots: { default: () => h('p', 'Привет'), icon: () => h('svg', { 'data-testid': 'icon' }) }
  });
  return { message: screen.getByText('Привет'), onTrigger };
}

describe('SwipeReply', () => {
  test('a left drag past 48px triggers on release and snaps back', async () => {
    const { message, onTrigger } = mountMessage();
    const base = { ...touch, clientY: 10 };
    await fireEvent.pointerDown(message, { ...base, clientX: 300 });
    await fireEvent.pointerMove(message, { ...base, clientX: 100 });
    expect(screen.getByTestId('icon')).toBeTruthy();
    expect(message.parentElement?.style.transform).toBe('translateX(-72px)');
    expect(onTrigger).not.toHaveBeenCalled();
    await fireEvent.pointerUp(message, { ...base, clientX: 100 });
    expect(onTrigger).toHaveBeenCalledOnce();
    expect(message.parentElement?.style.transform).toBe('');
    expect(screen.queryByTestId('icon')).toBeNull();
  });

  test('short, rightward, vertical, edge and cancelled drags do not trigger', async () => {
    const { message, onTrigger } = mountMessage();
    await drag(message, [300, 10], [260, 10]);
    await drag(message, [100, 10], [250, 10]);
    await drag(message, [300, 10], [230, 120]);
    await drag(message, [20, 10], [-80, 10]);
    const base = { ...touch, clientY: 10 };
    await fireEvent.pointerDown(message, { ...base, clientX: 300 });
    await fireEvent.pointerMove(message, { ...base, clientX: 200 });
    await fireEvent.pointerCancel(message, { ...base, clientX: 200 });
    expect(onTrigger).not.toHaveBeenCalled();
  });

  test('disabled ignores the drag', async () => {
    const { message, onTrigger } = mountMessage({ disabled: true });
    await drag(message, [300, 10], [100, 10]);
    expect(onTrigger).not.toHaveBeenCalled();
  });

  test('a drag that starts on sideways scrolling content is left to it', async () => {
    const onTrigger = vi.fn();
    render(SwipeReply, {
      props: { onTrigger },
      slots: { default: () => h('div', { style: 'overflow-x: auto' }, [h('p', 'Код')]) }
    });
    const code = screen.getByText('Код');
    const scroller = code.parentElement;
    Object.defineProperty(scroller, 'scrollWidth', { value: 500 });
    Object.defineProperty(scroller, 'clientWidth', { value: 200 });
    await drag(code, [300, 10], [100, 10]);
    expect(onTrigger).not.toHaveBeenCalled();
  });
});
