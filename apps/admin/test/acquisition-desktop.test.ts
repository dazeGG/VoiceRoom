// The Desktop page of the acquisition section: launches from the app, site clicks beside them, the first
// 30 days as independent shares, and what it says when the app has reported nothing.

import { cleanup, screen, within } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import AcquisitionDesktopPage from '../src/pages/acquisition/AcquisitionDesktopPage.vue';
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

const DAY = 86_400_000;
const dates = (from: string, count: number) =>
  Array.from({ length: count }, (_, index) =>
    new Date(Date.parse(`${from}T00:00:00Z`) + index * DAY).toISOString().slice(0, 10)
  );
const launchDay = (date: string, value: number | null) => ({
  date,
  firstLaunches: value,
  launches: value === null ? null : value * 3,
  versionUpdates: value === null ? null : 1
});
const lifecycle = (days: ReturnType<typeof launchDay>[] | undefined, over = {}) => ({
  trackingSince: '2026-12-02',
  partial: true,
  provisional: true,
  lateRecords: 2,
  firstLaunches: 28,
  launches: 84,
  versionUpdates: 14,
  matureInstallations: 10,
  activatedWithin30Days: 8,
  usedWithin30Days: 5,
  ...(days ? { days } : {}),
  ...over
});
const adoption = (life: unknown, over = {}) => ({
  ok: true,
  from: '2026-12-01',
  to: '2026-12-14',
  siteDownloadClicks: 5,
  assetDownloads: { version: '2.1.0', count: 53 },
  lifecycle: life,
  ...over
});
const currentDays = dates('2026-12-01', 14).map((date) => launchDay(date, 2));
const earlierDays = (value: number | null) => dates('2026-11-17', 14).map((date) => launchDay(date, value));
const siteDay = (date: string) => ({ date, pageviews: 4, visits: 2, downloadClicks: 1, browserClicks: 1 });
const site = {
  ok: true,
  available: true,
  from: '2026-12-01',
  to: '2026-12-14',
  trackingSince: '2026-11-01',
  provisional: false,
  pageviews: 56,
  visits: 28,
  days: dates('2026-12-01', 14).map(siteDay),
  sources: [],
  download: { clicks: 14, visits: 10, rate: 0.35 },
  openInBrowser: { clicks: 14, visits: 10, rate: 0.35 }
};

const isCurrent = (url: URL) => url.searchParams.get('to') === moscowDay(Date.now());
const noLifecycle = { body: adoption(null) };
function stubDesktop(current: Reply, earlier: Reply, acquisition: Reply = { body: site }) {
  return stubApi({
    'GET /api/admin/metrics/desktop': (url) => (isCurrent(url) ? current : earlier),
    'GET /api/admin/metrics/acquisition': acquisition
  });
}
const unavailable = { body: { ok: true, available: false } };

test('launches, updates and site clicks are one explorer, compared with a fully observed earlier period', async () => {
  stubDesktop(
    { body: adoption(lifecycle(currentDays)) },
    { body: adoption(lifecycle(earlierDays(1), { firstLaunches: 14 })) }
  );
  renderAsStaff(AcquisitionDesktopPage);
  const list = await screen.findByRole('radiogroup', { name: 'Показатели Desktop' });
  for (const name of ['Запуски', 'Обновления', 'Нажали «Скачать» на сайте']) {
    expect(within(list).getByRole('radio', { name })).toBeTruthy();
  }
  await vi.waitFor(() => {
    expect(within(list).getByRole('radio', { name: 'Первые запуски', description: '28 +100%' })).toBeTruthy();
  });
});

test('the first 30 days are three independent shares of the first, and the last release is the GitHub count', async () => {
  stubDesktop({ body: adoption(lifecycle(currentDays)) }, noLifecycle);
  renderAsStaff(AcquisitionDesktopPage);
  const steps = await screen.findByRole('list', { name: 'Первые 30 дней после установки' });
  expect(
    within(steps)
      .getAllByRole('listitem')
      .map((item) => item.textContent?.replace(/\s+/g, ' ').trim())
  ).toEqual(['10 Установили', '8 80% Вошли в аккаунт', '5 50% Пользовались']);
  const release = screen.getByRole('region', { name: 'Последний релиз' });
  expect(within(release).getByText('2.1.0')).toBeTruthy();
  expect(within(release).getByText('53 скачивания')).toBeTruthy();
  expect(within(release).getByText('Счётчик GitHub. Выбранный период на него не влияет.')).toBeTruthy();
  // Tracking start, partial and late records are one note.
  expect(screen.getAllByText(/Данные неполные/)).toHaveLength(1);
  expect(screen.getByText(/Учёт идёт с 2 декабря/)).toBeTruthy();
  expect(screen.getByText(/Запоздавших событий: 2/)).toBeTruthy();
});

test('with no mature installations the shares are left out, not divided by zero', async () => {
  stubDesktop(
    {
      body: adoption(lifecycle(currentDays, { matureInstallations: 0, activatedWithin30Days: 0, usedWithin30Days: 0 }))
    },
    noLifecycle
  );
  renderAsStaff(AcquisitionDesktopPage);
  const steps = await screen.findByRole('list', { name: 'Первые 30 дней после установки' });
  expect(steps.textContent).not.toMatch(/NaN|Infinity|%/);
});

test('without a report from the app, downloads and site clicks stay and one calm block explains', async () => {
  stubDesktop({ body: adoption(null) }, noLifecycle, unavailable);
  renderAsStaff(AcquisitionDesktopPage);
  expect(await screen.findByText('Приложение ещё не прислало данных за этот период')).toBeTruthy();
  expect(screen.getByText(/версий Desktop, в которых включена анонимная статистика/)).toBeTruthy();
  const figures = screen.getByRole('list', { name: 'Показатели за период' });
  expect(within(figures).getByText('Нажали «Скачать» на сайте')).toBeTruthy();
  expect(within(figures).getByText('5')).toBeTruthy();
  expect(screen.getByText('53 скачивания')).toBeTruthy();
  expect(screen.queryByRole('radiogroup')).toBeNull();
  expect(screen.queryByText('Первые 30 дней после установки')).toBeNull();
});

test('without the app report the site clicks still get their chart when the site has daily series', async () => {
  stubDesktop({ body: adoption(null) }, noLifecycle);
  renderAsStaff(AcquisitionDesktopPage);
  const list = await screen.findByRole('radiogroup', { name: 'Показатели Desktop' });
  expect(within(list).getAllByRole('radio')).toHaveLength(1);
  expect(within(list).getByRole('radio', { name: 'Нажали «Скачать» на сайте' })).toBeTruthy();
});

test('an API without daily series shows the launches as figures', async () => {
  stubDesktop({ body: adoption(lifecycle(undefined)) }, noLifecycle, unavailable);
  renderAsStaff(AcquisitionDesktopPage);
  const figures = await screen.findByRole('list', { name: 'Показатели за период' });
  expect(
    within(figures)
      .getAllByRole('listitem')
      .map((item) => item.textContent?.trim())
  ).toEqual(['Первые запуски28', 'Запуски84', 'Обновления14', 'Нажали «Скачать» на сайте5']);
  expect(screen.queryByRole('radiogroup')).toBeNull();
});

test('dates before tracking began are not zero in the explorer figure', async () => {
  const days = dates('2026-12-01', 14).map((date, index) => launchDay(date, index < 7 ? null : 1));
  stubDesktop({ body: adoption(lifecycle(days, { firstLaunches: 7 })) }, noLifecycle);
  renderAsStaff(AcquisitionDesktopPage);
  const list = await screen.findByRole('radiogroup', { name: 'Показатели Desktop' });
  expect(within(list).getByRole('radio', { name: 'Первые запуски', description: '7' })).toBeTruthy();
});

test('a failed load is a notice with retry', async () => {
  let failing = true;
  stubApi({
    'GET /api/admin/metrics/desktop': () =>
      failing
        ? { status: 500, body: { ok: false, error: 'down', code: 'internal_error' } }
        : { body: adoption(lifecycle(currentDays)) },
    'GET /api/admin/metrics/acquisition': unavailable
  });
  renderAsStaff(AcquisitionDesktopPage);
  expect(await screen.findByRole('alert')).toBeTruthy();
  failing = false;
  await userEvent.click(screen.getByRole('button', { name: 'Повторить' }));
  expect(await screen.findByRole('radiogroup', { name: 'Показатели Desktop' })).toBeTruthy();
});
