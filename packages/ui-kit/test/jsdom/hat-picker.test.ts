import { render, screen } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { expect, test } from 'vitest';
import { HatPicker } from '@voiceroom/ui-kit/components';

function at<T>(items: T[], index: number): T {
  const item = items[index];
  if (item === undefined) throw new Error(`no item at ${index}`);
  return item;
}

const options = [
  { value: 'none', label: 'Без шапки' },
  { value: 'santa', label: 'Красная' },
  { value: 'knit', label: 'Вязаная' },
  { value: 'party', label: 'Компания', hint: 'За звонок втроём', loops: true },
  { value: 'antlers', label: 'Рожки с гирляндой', hint: '10 часов в голосе · 6 из 10', locked: true, progress: 60 },
  { value: 'midnight', label: 'Новогодняя ночь', hint: 'Зайти в голос 1 января до 8:00', locked: true }
] as const;

function renderPicker(props: Record<string, unknown> = {}) {
  return render(HatPicker, {
    props: { options, name: 'Анна', heartLabel: 'Любимая', modelValue: 'santa', ...props },
    attrs: { 'aria-label': 'Новогодняя шапка' }
  });
}

test('the picker lists every option as a radio and marks the chosen one', () => {
  renderPicker();

  expect(screen.getAllByRole('radio')).toHaveLength(6);
  expect(screen.getByRole('radio', { name: 'Красная', checked: true })).toBeTruthy();
  expect(screen.getByRole('radio', { name: 'Без шапки', checked: false })).toBeTruthy();
});

test('choosing a card emits the new value', async () => {
  const view = renderPicker();

  await userEvent.click(screen.getByRole('radio', { name: 'Компания' }));

  expect(view.emitted('update:modelValue')).toEqual([['party']]);
});

test('a locked card cannot be chosen, shows how to earn it and the antlers progress', async () => {
  const view = renderPicker();
  const antlers = screen.getByRole('radio', { name: 'Рожки с гирляндой' });

  expect(antlers.hasAttribute('disabled')).toBe(true);
  expect(antlers.textContent).toContain('10 часов в голосе · 6 из 10');
  expect(antlers.querySelector('[role="progressbar"]')?.getAttribute('aria-valuenow')).toBe('60');
  expect(screen.getByRole('radio', { name: 'Новогодняя ночь' }).querySelector('[role="progressbar"]')).toBeNull();

  await userEvent.click(antlers);
  expect(view.emitted('update:modelValue')).toBeUndefined();
});

test('only earned hats offer the heart, and it marks one hat at a time', async () => {
  const view = renderPicker({ heart: 'party' });

  // Free and earned hats only: santa, knit and party. Not «Без шапки», not the locked ones.
  const hearts = screen.getAllByRole('button', { name: 'Любимая' });
  expect(hearts).toHaveLength(3);
  expect(hearts.map((heart) => heart.getAttribute('aria-pressed'))).toEqual(['false', 'false', 'true']);

  await userEvent.click(at(hearts, 2));
  expect(view.emitted('update:heart')).toEqual([[null]]);

  await userEvent.click(at(hearts, 0));
  expect(view.emitted('update:heart')?.[1]).toEqual(['santa']);
});

test('an earned hat loops on its preview and a locked one stays still', () => {
  const { container } = renderPicker();
  const motions = Array.from(container.querySelectorAll('.ui-avatar-hat'), (hat) => [
    hat.getAttribute('data-hat'),
    hat.classList.contains('ui-avatar-hat--loop')
  ]);

  expect(motions).toEqual([
    ['santa', false],
    ['knit', false],
    ['party', true],
    ['antlers', false],
    ['midnight', false]
  ]);
});

test('a disabled picker blocks the choice and the heart', async () => {
  const view = renderPicker({ disabled: true });

  await userEvent.click(screen.getByRole('radio', { name: 'Вязаная' }));
  for (const heart of screen.getAllByRole('button', { name: 'Любимая' })) await userEvent.click(heart);

  expect(view.emitted('update:modelValue')).toBeUndefined();
  expect(view.emitted('update:heart')).toBeUndefined();
});

test('the compact picker is a row of avatar-only radios with no heart, hint or progress', async () => {
  const view = renderPicker({
    compact: true,
    options: options.filter((option) => option.value !== 'none')
  });

  expect(screen.getAllByRole('radio')).toHaveLength(5);
  expect(screen.queryByRole('button', { name: 'Любимая' })).toBeNull();
  expect(screen.queryByText('За звонок втроём')).toBeNull();
  expect(screen.queryByRole('progressbar')).toBeNull();
  await userEvent.click(screen.getByRole('radio', { name: 'Вязаная' }));
  expect(view.emitted('update:modelValue')).toEqual([['knit']]);
  expect(view.container.querySelector('.ui-avatar-hat--putOn')).toBeNull();
});
