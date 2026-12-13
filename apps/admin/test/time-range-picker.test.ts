import { h, ref } from 'vue';
import { render, screen, within } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { expect, test, vi } from 'vitest';
import TimeRangePicker from '../src/TimeRangePicker.vue';
import { renderFixture } from './helpers/render.ts';
import { PRODUCT_PRESETS, type TimeRange } from '../src/time-range.ts';

test('custom dates leave no ready-made span marked until one is chosen again', async () => {
  const changed = vi.fn<(next: TimeRange) => void>();
  renderFixture(() => {
    const value = ref<TimeRange>({ kind: 'preset', id: '7d' });
    return () =>
      h(TimeRangePicker, {
        value: value.value,
        presets: PRODUCT_PRESETS,
        withTime: false,
        onChange(next: TimeRange) {
          changed(next);
          value.value = next;
        }
      });
  });
  await userEvent.click(screen.getByRole('button', { name: '7 дней' }));
  // The span in force is the marked one.
  expect(
    within(screen.getByRole('group', { name: 'Готовые периоды' })).getByRole('button', {
      name: '7 дней',
      pressed: true
    })
  ).toBeTruthy();
  await userEvent.click(screen.getByRole('button', { name: 'Показать' }));
  expect(changed.mock.lastCall?.[0].kind).toBe('custom');
  expect(screen.queryByRole('dialog')).toBeNull();
  changed.mockClear();

  await userEvent.click(screen.getByRole('button', { name: /^Период: / }));
  const group = within(await screen.findByRole('group', { name: 'Готовые периоды' }));
  expect(group.queryAllByRole('button', { pressed: true })).toHaveLength(0);
  expect(changed).not.toHaveBeenCalled();
  await userEvent.click(group.getByRole('button', { name: '14 дней' }));
  expect(changed).toHaveBeenLastCalledWith({ kind: 'preset', id: '14d' });
  expect(screen.queryByRole('dialog')).toBeNull();
});

test('invalid custom range stays editable and focused until corrected', async () => {
  const changed = vi.fn<(range: TimeRange) => void>();
  render(TimeRangePicker, {
    props: { value: { kind: 'preset', id: '7d' }, presets: PRODUCT_PRESETS, withTime: false, onChange: changed }
  });
  await userEvent.click(screen.getByRole('button', { name: '7 дней' }));
  const from = screen.getByLabelText('С');
  const to = screen.getByLabelText('По');
  await userEvent.clear(from);
  await userEvent.type(from, '2026-11-16');
  await userEvent.clear(to);
  await userEvent.type(to, '2026-11-15');
  const apply = screen.getByRole('button', { name: 'Показать' });
  await userEvent.click(apply);
  expect(changed).not.toHaveBeenCalled();
  expect(screen.getByRole('alert').textContent).toContain('Начало должно быть раньше конца');
  expect(screen.getByRole('dialog').contains(document.activeElement)).toBe(true);
  expect(document.activeElement).toBe(apply);
  await userEvent.clear(to);
  await userEvent.type(to, '2026-11-17');
  expect(screen.queryByRole('alert')).toBeNull();
  await userEvent.click(apply);
  expect(changed).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(document.activeElement).toBe(screen.getByRole('button', { name: '7 дней' }));
});
