import { fireEvent, render, screen } from '@testing-library/vue';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { defineComponent, h } from 'vue';
import { usePress, type PressOptions } from '@voiceroom/ui-kit/components';

function mount(options: Partial<PressOptions> = {}) {
  const onLongPress = vi.fn<(event: PointerEvent) => void>();
  const onDoubleTap = vi.fn();
  const onClick = vi.fn();
  render(
    defineComponent(() => {
      const press = usePress({ onLongPress, onDoubleTap, ...options });
      return () =>
        h('div', { ...press, 'data-testid': 'surface', onClick }, [
          'Сообщение',
          h('button', { type: 'button' }, 'Ссылка')
        ]);
    })
  );
  return { onLongPress, onDoubleTap, onClick, surface: screen.getByTestId('surface') };
}

const touch = { pointerType: 'touch', isPrimary: true, pointerId: 1, clientX: 100, clientY: 100 };

/** False when the default action was prevented. */
function openContextMenu(element: Element): boolean {
  return element.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
}

async function tap(element: Element): Promise<void> {
  await fireEvent.pointerDown(element, touch);
  await fireEvent.pointerUp(element, touch);
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  Reflect.deleteProperty(navigator, 'vibrate');
});

describe('usePress long press', () => {
  test('fires after the delay with the press event and vibrates', async () => {
    const vibrate = vi.fn();
    Object.defineProperty(navigator, 'vibrate', { value: vibrate, configurable: true });
    const { onLongPress, surface } = mount();
    await fireEvent.pointerDown(surface, touch);
    vi.advanceTimersByTime(449);
    expect(onLongPress).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(onLongPress).toHaveBeenCalledOnce();
    expect(onLongPress.mock.calls[0]?.[0].target).toBe(surface);
    expect(vibrate).toHaveBeenCalledWith(10);
  });

  test('a mouse press and a disabled surface do nothing', async () => {
    const mouse = mount();
    await fireEvent.pointerDown(mouse.surface, { ...touch, pointerType: 'mouse' });
    vi.advanceTimersByTime(1000);
    expect(mouse.onLongPress).not.toHaveBeenCalled();
  });

  test('disabled is read at the press', async () => {
    const { onLongPress, surface } = mount({ disabled: () => true });
    await fireEvent.pointerDown(surface, touch);
    vi.advanceTimersByTime(1000);
    expect(onLongPress).not.toHaveBeenCalled();
  });

  test.each([
    ['a move', (el: Element) => fireEvent.pointerMove(el, { ...touch, clientY: 109 })],
    ['a scroll', () => fireEvent.scroll(document.body)],
    ['a cancelled pointer', (el: Element) => fireEvent.pointerCancel(el, touch)],
    ['an early release', (el: Element) => fireEvent.pointerUp(el, touch)]
  ])('%s cancels it', async (_name, interrupt) => {
    const { onLongPress, surface } = mount();
    await fireEvent.pointerDown(surface, touch);
    await interrupt(surface);
    vi.advanceTimersByTime(1000);
    expect(onLongPress).not.toHaveBeenCalled();
  });

  test('swallows the following click and context menu exactly once', async () => {
    const { onClick, surface } = mount();
    await fireEvent.pointerDown(surface, touch);
    vi.advanceTimersByTime(450);
    expect(openContextMenu(surface)).toBe(false);
    await fireEvent.pointerUp(surface, touch);
    await fireEvent.click(surface);
    expect(onClick).not.toHaveBeenCalled();
    await fireEvent.click(surface);
    expect(onClick).toHaveBeenCalledOnce();
    expect(openContextMenu(surface)).toBe(true);
  });

  test('a later click is not swallowed when the browser sent none', async () => {
    const { onClick, surface } = mount();
    await fireEvent.pointerDown(surface, touch);
    vi.advanceTimersByTime(450);
    await fireEvent.pointerUp(surface, touch);
    vi.advanceTimersByTime(700);
    await fireEvent.click(surface);
    expect(onClick).toHaveBeenCalledOnce();
  });

  test('a native context menu that arrives first counts as the long press', async () => {
    const { onLongPress, surface } = mount();
    await fireEvent.pointerDown(surface, touch);
    expect(openContextMenu(surface)).toBe(false);
    vi.advanceTimersByTime(1000);
    expect(onLongPress).toHaveBeenCalledOnce();
  });
});

describe('usePress double tap', () => {
  test('two quick taps fire once', async () => {
    const { onDoubleTap, surface } = mount();
    await tap(surface);
    vi.advanceTimersByTime(100);
    await tap(surface);
    expect(onDoubleTap).toHaveBeenCalledOnce();
  });

  test('slow taps and taps on a button do not count', async () => {
    const { onDoubleTap, surface } = mount();
    await tap(surface);
    vi.advanceTimersByTime(400);
    await tap(surface);
    const button = screen.getByRole('button', { name: 'Ссылка' });
    await tap(button);
    await tap(button);
    expect(onDoubleTap).not.toHaveBeenCalled();
  });
});
