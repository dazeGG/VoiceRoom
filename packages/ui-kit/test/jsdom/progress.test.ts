import { render, screen } from '@testing-library/vue';
import { expect, test } from 'vitest';
import { Progress } from '@voiceroom/ui-kit/components';

test('determinate progress exposes its value and name', () => {
  render(Progress, { props: { label: 'Загрузка изображения', value: 64 } });
  const bar = screen.getByRole('progressbar', { name: 'Загрузка изображения' });
  expect(bar.getAttribute('aria-valuenow')).toBe('64');
  expect(screen.getByText('64%')).toBeTruthy();
});

test('a bar without visible text still exposes the label and current value', () => {
  render(Progress, { props: { label: 'Загрузка файла', value: 64, hideLabel: true, hidePercent: true } });
  expect(screen.getByRole('progressbar', { name: 'Загрузка файла' }).getAttribute('aria-valuenow')).toBe('64');
  expect(screen.queryByText('64%')).toBeNull();
});

test('indeterminate progress has a name without a current value', () => {
  render(Progress, { props: { label: 'Подключение к экрану' } });
  expect(screen.getByRole('progressbar', { name: 'Подключение к экрану' }).hasAttribute('aria-valuenow')).toBe(false);
});
