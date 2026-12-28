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

test('a high level is marked as a warning', () => {
  render(Progress, { props: { label: 'Диск', value: 78, warning: true } });
  expect(screen.getByRole('progressbar', { name: 'Диск' }).classList.contains('ui-progress--warning')).toBe(true);
});

test('a failure takes precedence over a warning', () => {
  render(Progress, { props: { label: 'Диск', value: 95, warning: true, error: true } });
  const bar = screen.getByRole('progressbar', { name: 'Диск' });
  expect(bar.classList.contains('ui-progress--error')).toBe(true);
  expect(bar.classList.contains('ui-progress--warning')).toBe(false);
});

test('a neutral tone is marked on the bar', () => {
  render(Progress, { props: { label: 'Память', value: 30, tone: 'neutral' } });
  expect(screen.getByRole('progressbar', { name: 'Память' }).classList.contains('ui-progress--neutral')).toBe(true);
});

test('a meter is decoration: its numbers are written next to it', () => {
  const { container } = render(Progress, { props: { label: '', variant: 'meter', size: 'lg', value: 40 } });
  expect(screen.queryByRole('progressbar')).toBeNull();
  expect(container.querySelector('.ui-progress--meter')?.getAttribute('aria-hidden')).toBe('true');
});
