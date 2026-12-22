// The site page of the acquisition section: one explorer over the daily series, sources, weeks and CTA shares;
// the comparison only against a fully observed earlier period; the setup help when there is no data.

import { cleanup, screen, within } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import AcquisitionSitePage from '../src/pages/acquisition/AcquisitionSitePage.vue';
import { moscowDay } from '../src/time-range.ts';
import { stubApi, type Reply } from './helpers/api.ts';
import { stubChartBox } from './helpers/chart-box.ts';
import { renderAsStaff } from './helpers/render.ts';

let restoreChartBox = () => {};
beforeEach(() => {
  restoreChartBox = stubChartBox();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  restoreChartBox();
});

type Count = number | null;
const DAY = 86_400_000;
const dates = (from: string, count: number) =>
  Array.from({ length: count }, (_, index) =>
    new Date(Date.parse(`${from}T00:00:00Z`) + index * DAY).toISOString().slice(0, 10)
  );
const day = (date: string, visits: Count, rest = visits === null ? null : 2) => ({
  date,
  visits,
  pageviews: visits === null ? null : visits * 2,
  downloadClicks: rest,
  browserClicks: rest
});

const available = {
  ok: true,
  available: true,
  from: '2026-12-01',
  to: '2026-12-14',
  trackingSince: '2026-11-17',
  coveredDays: 14,
  partial: false,
  provisional: false,
  pageviews: 280,
  visits: 140,
  sources: [
    { source: 'search', visits: 40 },
    { source: 'direct', visits: 100 }
  ],
  download: { clicks: 28, visits: 14, rate: 0.1 },
  openInBrowser: { clicks: 14, visits: 7, rate: 0.05 }
};
const currentDays = dates('2026-12-01', 14).map((date) => day(date, 10));
const earlierDays = (visits: Count) => dates('2026-11-17', 14).map((date) => day(date, visits));

/** Answers the report for the selected period and, for the period before it, `earlier`. */
function stubSite(current: Reply, earlier: Reply) {
  return stubApi({
    'GET /api/admin/metrics/acquisition': (url) =>
      url.searchParams.get('to') === moscowDay(Date.now()) ? current : earlier
  });
}

test('the explorer shows the site metrics with their change against a fully observed earlier period', async () => {
  const calls = stubSite(
    { body: { ...available, days: currentDays } },
    { body: { ...available, from: '2026-11-17', to: '2026-11-30', days: earlierDays(5) } }
  );
  renderAsStaff(AcquisitionSitePage);
  const list = await screen.findByRole('radiogroup', { name: 'Показатели сайта' });
  for (const name of [
    'Просмотры страниц',
    'Нажали «Открыть в браузере» на странице загрузки',
    'Нажали «Скачать» на странице загрузки'
  ]) {
    expect(within(list).getByRole('radio', { name })).toBeTruthy();
  }
  expect(within(list).getByRole('radio', { name: 'Визиты', checked: true, description: '140 +100%' })).toBeTruthy();
  expect(calls.filter(({ url }) => url.pathname.endsWith('/acquisition'))).toHaveLength(2);
});

test('create-room clicks appear in the metrics, visit share, and weekly table', async () => {
  stubSite(
    {
      body: {
        ...available,
        createRoom: { clicks: 42, visits: 28, rate: 0.2 },
        days: currentDays.map((value) => ({ ...value, createRoomClicks: 3 }))
      }
    },
    { body: { ok: true, available: false } }
  );
  renderAsStaff(AcquisitionSitePage);
  const list = await screen.findByRole('radiogroup', { name: 'Показатели сайта' });
  expect(within(list).getByRole('radio', { name: 'Нажали «Создать комнату»', description: '42' })).toBeTruthy();
  const shares = screen.getByRole('region', { name: 'Доля визитов с нажатием' });
  expect(shares.textContent).toContain('28 из 140 визитов, 20%');
  const weeks = screen.getByRole('region', { name: 'Статистика сайта по неделям' });
  expect(within(weeks).getByRole('columnheader', { name: 'Создать комнату' })).toBeTruthy();
  expect(within(weeks).getByRole('cell', { name: '21' })).toBeTruthy();
});

test('a failed or unavailable earlier period only removes the comparison', async () => {
  for (const earlier of [
    { status: 500, body: { ok: false, error: 'down', code: 'internal_error' } },
    { body: { ok: true, available: false } },
    { body: { ...available, days: earlierDays(null) } },
    { body: { ...available, days: [...earlierDays(5).slice(0, 13), day('2026-11-30', null)] } }
  ] satisfies Reply[]) {
    stubSite({ body: { ...available, days: currentDays } }, earlier);
    const view = renderAsStaff(AcquisitionSitePage);
    const list = await screen.findByRole('radiogroup', { name: 'Показатели сайта' });
    await vi.waitFor(() => {
      expect(within(list).getByRole('radio', { name: 'Визиты', description: '140' })).toBeTruthy();
    });
    expect(screen.queryByText('к прошлому периоду')).toBeNull();
    view.unmount();
  }
});

test('sources, weeks and the click shares are listed; unobserved dates are not zero', async () => {
  stubSite(
    {
      body: {
        ...available,
        partial: true,
        provisional: true,
        coveredDays: 13,
        days: [day('2026-12-01', null), ...currentDays.slice(1)]
      }
    },
    { body: { ok: true, available: false } }
  );
  renderAsStaff(AcquisitionSitePage);
  const sources = await screen.findByRole('list', { name: 'Источники визитов' });
  expect(
    within(sources)
      .getAllByRole('listitem')
      .map((item) => item.textContent?.replace(/\s+/g, ' ').trim())
  ).toEqual(['Прямой переход 100 71%', 'Поиск 40 29%']);

  const weeks = screen.getByRole('region', { name: 'Статистика сайта по неделям' });
  const rows = within(weeks)
    .getAllByRole('row')
    .slice(1)
    .map((row) => [...row.querySelectorAll('th, td')].map((cell) => cell.textContent.trim()));
  expect(rows).toEqual([
    ['14 декабря', '10', '2', '2'],
    ['7–13 декабря', '70', '14', '14'],
    ['1–6 декабря', '50', '10', '10']
  ]);

  const shares = screen.getByRole('region', { name: 'Доля визитов с нажатием' });
  expect(shares.textContent).toMatch(/7 из 140 визитов, 5%/);
  expect(shares.textContent).toMatch(/14 из 140 визитов, 10%/);

  // One note on coverage, for the whole page.
  expect(screen.getAllByText(/Неполный учёт/)).toHaveLength(1);
  expect(screen.getByText(/данные есть за 13 дней/)).toBeTruthy();
  expect(screen.getByText(/Сегодня предварительно/)).toBeTruthy();
});

test('a week with no observed date shows dashes', async () => {
  stubSite(
    { body: { ...available, days: dates('2026-12-01', 14).map((date) => day(date, date < '2026-12-07' ? null : 10)) } },
    { body: { ok: true, available: false } }
  );
  renderAsStaff(AcquisitionSitePage);
  const weeks = await screen.findByRole('region', { name: 'Статистика сайта по неделям' });
  expect(within(weeks).getByRole('row', { name: /1–6 декабря/ }).textContent).toMatch(/—.*—.*—/);
});

test('an API without daily series shows the totals as figures and no chart', async () => {
  stubSite({ body: available }, { body: { ok: true, available: false } });
  renderAsStaff(AcquisitionSitePage);
  const figures = await screen.findByRole('list', { name: 'Показатели сайта' });
  expect(
    within(figures)
      .getAllByRole('listitem')
      .map((item) => item.textContent?.trim())
  ).toEqual([
    'Визиты140',
    'Просмотры страниц280',
    'Нажали «Открыть в браузере» на странице загрузки14',
    'Нажали «Скачать» на странице загрузки28'
  ]);
  expect(screen.queryByRole('radiogroup')).toBeNull();
  expect(screen.queryByRole('img')).toBeNull();
  expect(screen.queryByText('По неделям')).toBeNull();
});

test('without data the page says it cannot tell why and lists the setup steps', async () => {
  stubSite({ body: { ok: true, available: false } }, { body: { ok: true, available: false } });
  renderAsStaff(AcquisitionSitePage);
  expect(await screen.findByRole('heading', { name: 'Статистики сайта за этот период нет' })).toBeTruthy();
  expect(screen.getByText(/сбор выключен, либо за этот период не было ни одного визита/)).toBeTruthy();
  const steps = screen.getByRole('region', { name: 'Если сбор ещё не включён' });
  expect(within(steps).getAllByRole('listitem')).toHaveLength(3);
  expect(screen.queryByText('Визиты')).toBeNull();
  expect(screen.queryByRole('alert')).toBeNull();
});

test('a failed load is a notice with retry', async () => {
  let failing = true;
  stubApi({
    'GET /api/admin/metrics/acquisition': () =>
      failing
        ? { status: 500, body: { ok: false, error: 'down', code: 'internal_error' } }
        : { body: { ...available, days: currentDays } }
  });
  renderAsStaff(AcquisitionSitePage);
  expect(await screen.findByRole('alert')).toBeTruthy();
  failing = false;
  await userEvent.click(screen.getByRole('button', { name: 'Повторить' }));
  expect(await screen.findByRole('radiogroup', { name: 'Показатели сайта' })).toBeTruthy();
});
