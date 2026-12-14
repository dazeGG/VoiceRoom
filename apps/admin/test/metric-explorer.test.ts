// The metric explorer: a list of metrics, the chosen one as a big number with its change against the
// previous period and as one chart, and no invented comparison where there is none.

import { cleanup, render, screen, within } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import MetricExplorer from '../src/charts/MetricExplorer.vue';
import {
  aggregate,
  changeText,
  comparedFigures,
  withUnfinishedDay,
  type ExplorerMetric
} from '../src/charts/metric-explorer.ts';
import { stubChartBox } from './helpers/chart-box.ts';

let restoreChartBox = () => {};
beforeEach(() => {
  restoreChartBox = stubChartBox();
});
afterEach(() => {
  cleanup();
  restoreChartBox();
});

const count = (value: number) => String(value);
const labels = ['01.12', '02.12', '03.12', '04.12'];
const metric = (over: Partial<ExplorerMetric> & Pick<ExplorerMetric, 'id' | 'label'>): ExplorerMetric => ({
  current: [10, 20, 30, 40],
  previous: [20, 20, 20, 20],
  mode: 'sum',
  format: count,
  what: 'Что это.',
  ...over
});
const props = (metrics: ExplorerMetric[]) => ({ metrics, labels, period: '30 дней' });

test('a period becomes one figure by its mode, and its change is worded without a fake figure', () => {
  expect(aggregate([1, null, 5], 'sum')).toBe(6);
  expect(aggregate([1, null, 5], 'average')).toBe(3);
  expect(aggregate([1, null, 5, null], 'last')).toBe(5);
  expect(aggregate([null, null], 'sum')).toBeNull();
  expect(aggregate(undefined, 'sum')).toBeNull();
  expect(changeText(120, 100)).toBe('+20%');
  expect(changeText(80, 100)).toBe('−20%');
  expect(changeText(100, 100)).toBe('без изменений');
  expect(changeText(40, 40, 'points')).toBe('без изменений');
  expect(changeText(10.5, 10)).toBe('+5%');
  expect(changeText(10.2, 10)).toBe('+2%');
  expect(changeText(9.95, 10)).toBe('−0,5%');
  // Nothing before it, or a zero to divide by: no change, never Infinity.
  expect(changeText(5, null)).toBeNull();
  expect(changeText(null, 5)).toBeNull();
  expect(changeText(5, 0)).toBeNull();
  // A share changes in points, and a zero before it is a fair start.
  expect(changeText(12.5, 11, 'points')).toBe('+1,5 п.п.');
  expect(changeText(3, 0, 'points')).toBe('+3 п.п.');
});

test('the chosen metric is the big number with its change, the chart, and its description', async () => {
  render(MetricExplorer, {
    props: props([
      metric({ id: 'visits', label: 'Визиты', what: 'Заходы на сайт.' }),
      metric({ id: 'views', label: 'Просмотры', current: [1, 1, 1, 1], previous: [2, 2, 2, 2] })
    ])
  });
  const list = screen.getByRole('radiogroup', { name: 'Показатель' });
  expect(within(list).getByRole('radio', { name: 'Визиты', checked: true, description: '100 +25%' })).toBeTruthy();
  expect(screen.getByText('Визиты · 30 дней')).toBeTruthy();
  expect(screen.getAllByText('100').length).toBeGreaterThan(0);
  expect(screen.getByText(/\+25%/, { selector: '.admin-big-number__change' }).textContent).toContain(
    'к прошлому периоду'
  );
  expect(screen.getByText('Заходы на сайт.')).toBeTruthy();
  expect(screen.getByText('эти 30 дней')).toBeTruthy();
  expect(screen.getByText('прошлые 30 дней')).toBeTruthy();
  const chart = await screen.findByRole('img', { name: 'Визиты' });
  expect(
    [...chart.querySelectorAll('path[stroke]')].map((line) => line.classList.contains('admin-chart__line--dashed'))
  ).toEqual([false, true]);

  await userEvent.click(within(list).getByRole('radio', { name: 'Просмотры' }));
  expect(screen.getByText('Просмотры · 30 дней')).toBeTruthy();
  expect(await screen.findByRole('img', { name: 'Просмотры' })).toBeTruthy();
  expect(screen.getByText(/−50%/, { selector: '.admin-big-number__change' })).toBeTruthy();
});

test('a choice can be bound from outside', async () => {
  const onUpdate = vi.fn();
  render(MetricExplorer, {
    props: {
      ...props([metric({ id: 'a', label: 'Первый' }), metric({ id: 'b', label: 'Второй' })]),
      modelValue: 'b',
      'onUpdate:modelValue': onUpdate
    }
  });
  expect(screen.getByRole('radio', { name: 'Второй', checked: true })).toBeTruthy();
  await userEvent.click(screen.getByRole('radio', { name: 'Первый' }));
  expect(onUpdate).toHaveBeenCalledWith('a');
});

test('without a previous period there is no change text and no dashed line, and a previous zero gives no Infinity', async () => {
  const view = render(MetricExplorer, {
    props: props([metric({ id: 'visits', label: 'Визиты', previous: undefined })])
  });
  expect(screen.queryByText(/к прошлому периоду/)).toBeNull();
  expect(screen.queryByText('прошлые 30 дней')).toBeNull();
  const chart = await screen.findByRole('img', { name: 'Визиты' });
  expect(chart.querySelectorAll('.admin-chart__line--dashed')).toHaveLength(0);
  view.unmount();

  // A previous period with nothing measured is no period either.
  const unmeasured = render(MetricExplorer, {
    props: props([metric({ id: 'visits', label: 'Визиты', previous: [null, null, null, null] })])
  });
  expect(screen.queryByText(/к прошлому периоду/)).toBeNull();
  expect(screen.queryByText('прошлые 30 дней')).toBeNull();
  unmeasured.unmount();

  render(MetricExplorer, { props: props([metric({ id: 'visits', label: 'Визиты', previous: [0, 0, 0, 0] })]) });
  expect(screen.queryByText(/Infinity|NaN/)).toBeNull();
  expect(screen.queryByText(/к прошлому периоду/)).toBeNull();
  // A zero before it is still drawn as what it was.
  expect(screen.getByText('прошлые 30 дней')).toBeTruthy();
});

test('a metric with nothing measured says there is no data and draws no chart', () => {
  render(MetricExplorer, {
    props: props([
      metric({ id: 'a', label: 'Есть' }),
      metric({ id: 'b', label: 'Пусто', current: [null, null, null, null], previous: undefined })
    ])
  });
  const empty = screen.getByRole('radio', { name: 'Пусто' });
  expect(empty.getAttribute('aria-describedby')).toBeTruthy();
  expect(screen.getByRole('radio', { name: 'Пусто', description: 'Нет данных' })).toBeTruthy();
  return userEvent.click(empty).then(() => {
    expect(screen.getAllByText('Нет данных').length).toBeGreaterThan(1);
    expect(screen.queryByRole('img', { name: 'Пусто' })).toBeNull();
  });
});

test('the legend can be worded by the caller', async () => {
  render(MetricExplorer, {
    props: {
      ...props([metric({ id: 'a', label: 'Первый' })]),
      legend: { current: 'этот год', previous: 'прошлый год' }
    }
  });
  expect(screen.getByText('этот год')).toBeTruthy();
  expect(screen.getByText('прошлый год')).toBeTruthy();
});

test('with an unfinished last day the change counts finished days only, while the figure and chart keep today', async () => {
  // Four days of 10, 20, 30 and a partial 5 today; the period before had four full days of 20.
  const unfinished = metric({ id: 'visits', label: 'Визиты', current: [10, 20, 30, 5], unfinishedLast: true });
  expect(comparedFigures(unfinished)).toEqual({ current: 60, previous: 60 });
  render(MetricExplorer, { props: props([unfinished]) });
  // The big value is the whole period; the change is 60 against the first three days of the earlier one: none.
  expect(screen.getAllByText('65').length).toBeGreaterThan(0);
  expect(screen.getByText('без изменений', { selector: '.admin-big-number__change' })).toBeTruthy();
  expect(screen.getByText('Сравнение без сегодняшнего дня')).toBeTruthy();
  // Today stays on the chart.
  expect(await screen.findByRole('img', { name: 'Визиты' })).toBeTruthy();
});

test('an unfinished last day is left out of the last-value and average comparisons the same way', () => {
  const last = metric({
    id: 'a',
    label: 'А',
    mode: 'last',
    current: [10, 20, 99],
    previous: [5, 10, 20],
    unfinishedLast: true
  });
  // The last finished day against the same day of the earlier period.
  expect(comparedFigures(last)).toEqual({ current: 20, previous: 10 });
  const average = metric({
    id: 'b',
    label: 'Б',
    mode: 'average',
    current: [10, 20, 0],
    previous: [10, 10, 40],
    unfinishedLast: true
  });
  expect(comparedFigures(average)).toEqual({ current: 15, previous: 10 });
  // Only today: nothing to compare, and no note about it.
  const today = metric({ id: 'c', label: 'В', current: [7], previous: [9], unfinishedLast: true });
  expect(comparedFigures(today)).toBeNull();
  render(MetricExplorer, { props: { ...props([today]), labels: ['14.12'] } });
  expect(screen.queryByText('Сравнение без сегодняшнего дня')).toBeNull();
  expect(screen.queryByText(/к прошлому периоду/)).toBeNull();
  // Finished periods are compared whole, as before.
  expect(comparedFigures(metric({ id: 'd', label: 'Г' }))).toEqual({ current: 100, previous: 80 });
  expect(withUnfinishedDay([metric({ id: 'e', label: 'Д' })], false)[0]?.unfinishedLast).toBeUndefined();
  expect(withUnfinishedDay([metric({ id: 'e', label: 'Д' })], true)[0]?.unfinishedLast).toBe(true);
});
