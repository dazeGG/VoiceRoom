import { fireEvent, render, screen } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { defineComponent, h, ref } from 'vue';
import { ColorPicker } from '@voiceroom/ui-kit/components';
import { ACCENT_RANGE, BACKGROUND_RANGE, toOklch, type ColorRange } from '@voiceroom/ui-kit/theme-colors';
import { settle, stubOverlayDom } from '../../../../apps/web/test/helpers/overlay-dom';

stubOverlayDom();

beforeEach(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    }
  );
});

const presets = [
  { label: 'Volt', value: '#c9f558' },
  { label: 'Ice', value: '#66d5f7' },
  { label: 'Ночь', value: '#000000' }
];

interface Options {
  value?: string;
  range?: ColorRange;
  disabled?: boolean;
}

async function renderPicker({ value = '#c9f558', range = ACCENT_RANGE, disabled = false }: Options = {}) {
  const model = ref(value);
  const emitted = vi.fn<(hex: string) => void>();
  render(
    defineComponent({
      setup: () => () =>
        h(ColorPicker, {
          label: 'Акцент',
          range,
          presets,
          disabled,
          modelValue: model.value,
          'onUpdate:modelValue': (next: string) => {
            emitted(next);
            model.value = next;
          }
        })
    })
  );
  const trigger = screen.getByRole('button', { name: /^Акцент/ });
  const open = async () => {
    await userEvent.click(trigger);
    await settle();
  };
  return { model, emitted, trigger, open };
}

const area = () => screen.getByRole('slider', { name: 'Насыщенность и светлота' });
const hue = () => screen.getByRole('slider', { name: 'Оттенок' });
const hexField = () => screen.getByRole<HTMLInputElement>('textbox', { name: 'Код цвета' });

function stubAreaBox(): void {
  area().getBoundingClientRect = () => new DOMRect(10, 20, 200, 100);
}

function expectInRange(hex: string, range: ColorRange): void {
  const { l, c } = toOklch(hex);
  expect(hex).toMatch(/^#[\da-f]{6}$/);
  expect(l).toBeGreaterThanOrEqual(range.minLightness - 1e-6);
  expect(l).toBeLessThanOrEqual(range.maxLightness + 1e-6);
  expect(c).toBeLessThanOrEqual(range.maxChroma + 1e-6);
}

describe('ColorPicker', () => {
  test('a preset sets the colour and is marked as selected', async () => {
    const { model, open } = await renderPicker();
    await open();
    await userEvent.click(screen.getByRole('button', { name: 'Ice' }));
    expect(model.value).toBe('#66d5f7');
    expect(screen.getByRole('button', { name: 'Ice' }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByRole('button', { name: 'Volt' }).getAttribute('aria-pressed')).toBe('false');
  });

  test('a preset outside the range is fitted to it', async () => {
    const { model, open } = await renderPicker();
    await open();
    await userEvent.click(screen.getByRole('button', { name: 'Ночь' }));
    expectInRange(model.value, ACCENT_RANGE);
  });

  test('a typed hex outside the range is fitted and shown', async () => {
    const { model, open } = await renderPicker();
    await open();
    await userEvent.clear(hexField());
    await userEvent.type(hexField(), '#000000');
    await settle();
    expect(toOklch(model.value).l).toBeGreaterThanOrEqual(0.722);
    expect(hexField().value).toBe(model.value);
  });

  test('a pasted hex that fits to the current colour still repaints the field', async () => {
    const { model, emitted, open } = await renderPicker();
    await open();
    await userEvent.clear(hexField());
    await userEvent.paste('#000000');
    const fitted = model.value;
    await userEvent.clear(hexField());
    await userEvent.paste('000000');
    await settle();
    expect(hexField().value).toBe(fitted);
    expect(emitted).toHaveBeenLastCalledWith(fitted);
  });

  test('an incomplete hex keeps the text, emits nothing, and blur restores the colour', async () => {
    const { emitted, open } = await renderPicker();
    await open();
    await userEvent.clear(hexField());
    await userEvent.type(hexField(), '#12ab');
    expect(hexField().value).toBe('#12ab');
    expect(emitted).not.toHaveBeenCalled();
    await userEvent.tab();
    expect(hexField().value).toBe('#c9f558');
  });

  test('arrow keys move saturation and lightness on the area', async () => {
    const { model, open } = await renderPicker({ value: '#66d5f7' });
    await open();
    area().focus();
    const saturation = () => Number(area().getAttribute('aria-valuenow'));
    const start = saturation();
    const startLightness = toOklch(model.value).l;
    await userEvent.keyboard('{ArrowLeft}');
    expect(saturation()).toBe(start - 2);
    await userEvent.keyboard('{Shift>}{ArrowUp}{/Shift}');
    expect(toOklch(model.value).l).toBeGreaterThan(startLightness);
    expect(area().getAttribute('aria-valuetext')).toMatch(/^Насыщенность \d+ %, светлота \d+ %$/);
    await userEvent.keyboard('{End}');
    expect(saturation()).toBe(100);
    expectInRange(model.value, ACCENT_RANGE);
  });

  test('the hue survives a trip through grey', async () => {
    const { model, open } = await renderPicker({ value: '#66d5f7' });
    await open();
    const before = hue().getAttribute('aria-valuenow');
    const originalHue = toOklch(model.value).h;
    area().focus();
    await userEvent.keyboard('{Home}');
    expect(toOklch(model.value).c).toBeLessThan(0.002);
    expect(hue().getAttribute('aria-valuenow')).toBe(before);
    await userEvent.keyboard('{End}');
    expect(Math.abs(toOklch(model.value).h - originalHue)).toBeLessThan(2);
  });

  test('a grey colour set from outside keeps the previous hue', async () => {
    const { model, open } = await renderPicker({ value: '#66d5f7' });
    await open();
    const before = hue().getAttribute('aria-valuenow');
    model.value = '#ffffff';
    await settle();
    expect(hue().getAttribute('aria-valuenow')).toBe(before);
  });

  test('the hue slider changes the hue', async () => {
    const { model, open } = await renderPicker({ value: '#66d5f7' });
    await open();
    hue().focus();
    await userEvent.keyboard('{Home}');
    expect(hue().getAttribute('aria-valuenow')).toBe('0');
    expectInRange(model.value, ACCENT_RANGE);
    expect(model.value).not.toBe('#66d5f7');
  });

  test.each([
    ['accent', ACCENT_RANGE, '#66d5f7'],
    ['background', BACKGROUND_RANGE, '#0c0d0f']
  ])('dragging anywhere never leaves the %s range', async (_name, range, value) => {
    const { emitted, open } = await renderPicker({ value, range });
    await open();
    stubAreaBox();
    let seed = 42;
    const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
    for (let step = 0; step < 150; step++) {
      // Positions far outside the box too: the pointer is captured while dragging.
      const at = { clientX: random() * 400 - 90, clientY: random() * 300 - 80, button: 0 };
      await fireEvent.pointerDown(area(), at);
      await fireEvent.pointerUp(area(), at);
      if (step % 10 === 0) {
        hue().focus();
        await userEvent.keyboard('{ArrowRight>3/}');
      }
    }
    expect(emitted.mock.calls.length).toBeGreaterThan(100);
    for (const [hex] of emitted.mock.calls) expectInRange(hex, range);
  });

  test('the pointer updates the colour while it is held and not after release', async () => {
    const { emitted, open } = await renderPicker();
    await open();
    stubAreaBox();
    await fireEvent.pointerDown(area(), { clientX: 30, clientY: 40, button: 0 });
    await fireEvent.pointerMove(area(), { clientX: 190, clientY: 100 });
    expect(emitted).toHaveBeenCalledTimes(2);
    await fireEvent.pointerUp(area());
    await fireEvent.pointerMove(area(), { clientX: 60, clientY: 40 });
    expect(emitted).toHaveBeenCalledTimes(2);
  });

  test('Escape closes the panel and returns focus to the swatch', async () => {
    const { trigger, open } = await renderPicker();
    await open();
    area().focus();
    await userEvent.keyboard('{Escape}');
    await settle();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  test('a disabled picker does not open', async () => {
    const { open } = await renderPicker({ disabled: true });
    await open();
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
