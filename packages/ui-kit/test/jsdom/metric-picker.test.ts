import { render, screen, waitFor } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { expect, test } from 'vitest';
import { MetricPicker } from '@voiceroom/ui-kit/components';
import { defineComponent, h, ref } from 'vue';

const options = [
  { id: 'visits', label: 'Визиты', valueText: '1 240', changeText: '+22%', spark: [1, 4, 2, 6] },
  { id: 'views', label: 'Просмотры', valueText: '2 822', spark: [3, null, 5, 4] },
  { id: 'off', label: 'Выкл', valueText: '0', spark: [], disabled: true }
];

function mount(start: string, seen: string[] = []) {
  const value = ref(start);
  return render(
    defineComponent({
      setup: () => () =>
        h(MetricPicker<string>, {
          options,
          label: 'Показатель',
          modelValue: value.value,
          'onUpdate:modelValue': (next: string) => {
            value.value = next;
            seen.push(next);
          }
        })
    })
  );
}

test('is a radio group naming each metric and describing it with its figures', () => {
  mount('visits');
  expect(screen.getByRole('radiogroup', { name: 'Показатель' })).toBeTruthy();
  const visits = screen.getByRole('radio', { name: 'Визиты', checked: true });
  expect(visits.getAttribute('aria-describedby')).toBeTruthy();
  expect(screen.getByRole('radio', { name: 'Визиты', description: '1 240 +22%' })).toBeTruthy();
  // No change was given for the second metric: only its figure is read.
  expect(screen.getByRole('radio', { name: 'Просмотры', description: '2 822' })).toBeTruthy();
});

test('a click chooses the metric', async () => {
  const seen: string[] = [];
  mount('visits', seen);
  await userEvent.click(screen.getByRole('radio', { name: 'Просмотры' }));
  expect(seen).toEqual(['views']);
  await waitFor(() => expect(screen.getByRole('radio', { name: 'Просмотры', checked: true })).toBeTruthy());
});

test('arrow keys move the choice and skip a disabled metric', async () => {
  mount('visits');
  await userEvent.tab();
  expect(document.activeElement).toBe(screen.getByRole('radio', { name: 'Визиты' }));
  await userEvent.keyboard('{ArrowDown}');
  await waitFor(() => expect(screen.getByRole('radio', { name: 'Просмотры', checked: true })).toBeTruthy());
  await userEvent.keyboard('{ArrowDown}');
  await waitFor(() => expect(screen.getByRole('radio', { name: 'Визиты', checked: true })).toBeTruthy());
});

test('the line is decorative, breaks at a gap and is absent without values', () => {
  const { container } = mount('visits');
  const sparks = [...container.querySelectorAll('svg')];
  expect(sparks).toHaveLength(3);
  for (const spark of sparks) expect(spark.getAttribute('aria-hidden')).toBe('true');
  expect(sparks[0]?.querySelectorAll('path')).toHaveLength(1);
  expect(sparks[0]?.querySelector('path')?.getAttribute('d')?.match(/M/g)).toHaveLength(1);
  // A null in the middle splits the line into two runs.
  expect(sparks[1]?.querySelector('path')?.getAttribute('d')?.match(/M/g)).toHaveLength(2);
  expect(sparks[2]?.querySelector('path')).toBeNull();
});
