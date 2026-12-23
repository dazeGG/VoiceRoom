import { fireEvent, render, screen } from '@testing-library/vue';
import { expect, test, vi } from 'vitest';
import { CompareSlider } from '@voiceroom/ui-kit/components';

function renderSlider(props: { modelValue?: number } = {}) {
  const changed = vi.fn<(value: number) => void>();
  const view = render(CompareSlider, {
    props: {
      label: 'Граница между темами',
      'onUpdate:modelValue': (value: number) => {
        changed(value);
        void view.rerender({ modelValue: value });
      },
      ...props
    },
    slots: { before: '<p>Было</p>', after: '<p>Станет</p>' }
  });
  return { changed, slider: screen.getByRole<HTMLInputElement>('slider', { name: 'Граница между темами' }) };
}

test('shows both pictures and starts in the middle', () => {
  const { slider } = renderSlider();
  expect(screen.getByText('Было')).toBeTruthy();
  expect(screen.getByText('Станет')).toBeTruthy();
  expect(slider.value).toBe('50');
  expect(slider.getAttribute('aria-valuetext')).toBe('Граница на 50 %');
});

test('moving the input reports the new position and announces it', async () => {
  const { slider, changed } = renderSlider({ modelValue: 20 });
  await fireEvent.update(slider, '72.5');
  expect(changed).toHaveBeenLastCalledWith(72.5);
  expect(slider.value).toBe('72.5');
  expect(slider.getAttribute('aria-valuetext')).toBe('Граница на 73 %');
});

test('it is a keyboard reachable range over the whole width', () => {
  const { slider } = renderSlider();
  expect(slider.type).toBe('range');
  expect([slider.min, slider.max]).toEqual(['0', '100']);
  slider.focus();
  expect(document.activeElement).toBe(slider);
});

test('a position outside 0–100 is clamped', () => {
  expect(renderSlider({ modelValue: 140 }).slider.value).toBe('100');
});
