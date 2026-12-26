import { render, screen } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, test, vi } from 'vitest';
import { Slider } from '@voiceroom/ui-kit/components';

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

test('arrow keys step the value and report it', async () => {
  const onValueChange = vi.fn();
  const onUpdate = vi.fn();
  render(Slider, {
    props: { modelValue: 50, ariaLabel: 'Громкость', onValueChange, 'onUpdate:modelValue': onUpdate }
  });
  const slider = await screen.findByRole('slider', { name: 'Громкость' });
  slider.focus();
  await userEvent.keyboard('{ArrowRight}');
  expect(onUpdate).toHaveBeenLastCalledWith(55);
  expect(onValueChange).toHaveBeenLastCalledWith(55);
});

test('Home and End jump to the limits and the value stays clamped', async () => {
  const onValueChange = vi.fn();
  render(Slider, { props: { modelValue: 5, min: 0, max: 10, ariaLabel: 'Уровень', onValueChange } });
  (await screen.findByRole('slider', { name: 'Уровень' })).focus();
  await userEvent.keyboard('{End}');
  expect(onValueChange).toHaveBeenLastCalledWith(10);
  await userEvent.keyboard('{Home}');
  expect(onValueChange).toHaveBeenLastCalledWith(0);
});

test('exposes its value and value text for assistive tech', async () => {
  render(Slider, { props: { modelValue: 30, ariaLabel: 'Громкость', ariaValueText: '30 процентов' } });
  const slider = await screen.findByRole('slider', { name: 'Громкость' });
  expect(slider.getAttribute('aria-valuenow')).toBe('30');
  expect(slider.getAttribute('aria-valuetext')).toBe('30 процентов');
});

test('a disabled slider ignores the keyboard', async () => {
  const onValueChange = vi.fn();
  render(Slider, { props: { modelValue: 50, disabled: true, ariaLabel: 'Громкость', onValueChange } });
  (await screen.findByRole('slider', { name: 'Громкость' })).focus();
  await userEvent.keyboard('{ArrowRight}');
  expect(onValueChange).not.toHaveBeenCalled();
});

test('a press within the snap threshold of the default value snaps to it', async () => {
  const onValueChange = vi.fn();
  render(Slider, {
    props: { modelValue: 80, defaultValue: 50, snap: true, snapThreshold: 5, ariaLabel: 'Громкость', onValueChange }
  });
  const thumb = await screen.findByRole('slider', { name: 'Громкость' });
  const root = thumb.closest('.vr-slider');
  if (!(root instanceof HTMLElement)) throw new Error('slider root not found');
  root.setPointerCapture = () => {};
  root.releasePointerCapture = () => {};
  root.getBoundingClientRect = () => new DOMRect(0, 0, 100, 32);
  await userEvent.pointer({ keys: '[MouseLeft>]', target: root, coords: { clientX: 52, clientY: 10 } });
  expect(onValueChange).toHaveBeenLastCalledWith(50);
});

test('Shift+Arrow moves by ten percent while a regular arrow honours an explicit step', async () => {
  const onValueChange = vi.fn();
  render(Slider, { props: { modelValue: 0.5, min: 0, max: 1, step: 0.01, onValueChange } });
  const slider = await screen.findByRole('slider');
  slider.focus();
  await userEvent.keyboard('{ArrowRight}');
  expect(onValueChange).toHaveBeenLastCalledWith(0.51);
  await userEvent.keyboard('{Shift>}{ArrowLeft}{/Shift}');
  expect(onValueChange).toHaveBeenLastCalledWith(0.41);
});

test('a live background stays present when the standard fill is hidden', async () => {
  const view = render(Slider, { props: { showFill: false }, slots: { background: 'Уровень сигнала' } });
  expect(await screen.findByRole('slider')).toBeTruthy();
  expect(screen.getByText('Уровень сигнала')).toBeTruthy();
  expect(view.container.querySelector('.vr-slider__fill')).toBeNull();
});

test('the bare variant draws only its background and still seeks by keyboard', async () => {
  const onValueChange = vi.fn();
  const { container } = render(Slider, {
    props: { modelValue: 50, variant: 'bare', showFill: false, ariaLabel: 'Позиция', onValueChange },
    slots: { background: '<span>wave</span>' }
  });
  expect(screen.getByText('wave')).toBeTruthy();
  expect(container.querySelector('.vr-slider__thumb')).toBeNull();
  (await screen.findByRole('slider', { name: 'Позиция' })).focus();
  await userEvent.keyboard('{ArrowRight}');
  expect(onValueChange).toHaveBeenLastCalledWith(55);
});

test('the touch size steps like the default one', async () => {
  const onValueChange = vi.fn();
  render(Slider, { props: { modelValue: 16, min: 14, max: 22, size: 'lg', ariaLabel: 'Размер', onValueChange } });
  const slider = await screen.findByRole('slider', { name: 'Размер' });
  slider.focus();
  await userEvent.keyboard('{End}');
  expect(onValueChange).toHaveBeenLastCalledWith(22);
});
