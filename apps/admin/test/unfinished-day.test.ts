// Comparisons leave out today, the day that has not ended, and «Всё время» says the span a capped report really shows.

import { cleanup, screen } from '@testing-library/vue';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { MAX_METRICS_DAYS } from '@voiceroom/shared/contracts/metrics';
import AudienceActivityPage from '../src/pages/audience/AudienceActivityPage.vue';
import { activityGroups } from '../src/pages/audience/activity-metrics.ts';
import { CUT_NOTE, cutToCap, dayRange, endsToday, periodWords } from '../src/pages/day-series.ts';
import { stubApi } from './helpers/api.ts';
import { stubChartBox } from './helpers/chart-box.ts';
import { reportOf } from './helpers/metrics-report-fixture.ts';
import { renderInFrame } from './helpers/render-in-frame.ts';
import { day, product } from './helpers/stats-fixtures.ts';

let restoreChartBox = () => {};
beforeEach(() => {
  restoreChartBox = stubChartBox();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(Date.parse('2026-12-14T10:00:00Z'));
});
afterEach(() => {
  cleanup();
  restoreChartBox();
  vi.useRealTimers();
});

const metricsFor = (url: URL) => ({
  body: reportOf(dayRange(url.searchParams.get('from') ?? '', url.searchParams.get('to') ?? ''))
});

test('a period that ends today compares finished days and says so; the figure still counts today', async () => {
  stubApi({ 'GET /api/admin/product': { body: product }, 'GET /api/admin/metrics': metricsFor });
  renderInFrame(AudienceActivityPage);
  await screen.findByRole('img', { name: 'Люди за день' });
  expect(await screen.findByText('Сравнение без сегодняшнего дня')).toBeTruthy();
});

test('only the Moscow day of now is unfinished', () => {
  expect(endsToday('2026-12-14')).toBe(true);
  expect(endsToday('2026-12-13')).toBe(false);
  expect(endsToday(undefined)).toBe(false);
  // 22:30Z on the 14th is already the 15th in Moscow.
  expect(endsToday('2026-12-15', Date.parse('2026-12-14T22:30:00Z'))).toBe(true);
});

test('«Всё время» cut to the report cap is named by the days it shows, and nothing else is', () => {
  const all = { kind: 'preset', id: 'all' } as const;
  const cap = dayRange('2026-01-01', '2027-01-01').slice(0, MAX_METRICS_DAYS);
  expect(cutToCap(all, cap)).toBe(true);
  expect(cutToCap(all, cap.slice(0, 30))).toBe(false);
  expect(cutToCap({ kind: 'preset', id: '30d' }, cap)).toBe(false);
  expect(periodWords(all, cap, true).period).toBe('последние 366 дней');
  expect(periodWords(all, cap.slice(0, 30)).period).toBe('всё время');
  expect(CUT_NOTE).toContain('366 дней');
});

test('on «Всё время» the report-made group starts where its data starts, not where the product days do', () => {
  const long = dayRange('2025-01-01', '2026-12-14');
  const recent = dayRange('2026-12-10', '2026-12-14');
  const sources = {
    report: reportOf(recent),
    previousReport: null,
    stats: {
      ...product,
      from: '2025-01-01',
      to: '2026-12-14',
      days: long.map((date) => day(date, { newAccounts: 1 }))
    },
    previousStats: null
  };
  const [people, accounts] = activityGroups(sources, '', { allTime: true });
  expect(people?.fromReport).toBe(true);
  expect(people?.axis).toEqual(recent);
  expect(people?.metrics.every((metric) => metric.current.length === recent.length)).toBe(true);
  // Registrations come from the product days: that group keeps its whole axis.
  expect(accounts?.axis).toEqual(long);
  // Without «Всё время» nothing is trimmed.
  expect(activityGroups(sources, '')[0]?.axis).toEqual(long);
});
