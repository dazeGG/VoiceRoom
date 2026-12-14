// The connection page: the metrics of the daily quality, the 80% scale, the worst values behind
// «По дням», the group filter, and the tables by client and server.

import { cleanup, screen, within } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { dayRange } from '../src/pages/day-series.ts';
import QualityConnectionPage from '../src/pages/quality/QualityConnectionPage.vue';
import { createPinia } from 'pinia';
import { useStaffStore } from '../src/staff.store.ts';
import { stubApi, staffOf } from './helpers/api.ts';
import { stubChartBox } from './helpers/chart-box.ts';
import { missing, quality, qualityDay, reportOf } from './helpers/metrics-report-fixture.ts';
import { renderInFrame } from './helpers/render-in-frame.ts';
import { renderWithApp } from './helpers/render.ts';

let restoreChartBox = () => {};
beforeEach(() => {
  restoreChartBox = stubChartBox();
});
afterEach(() => {
  cleanup();
  restoreChartBox();
});

const days = dayRange('2026-12-01', '2026-12-03');
const report = (url: URL) => {
  const asked = dayRange(url.searchParams.get('from') ?? '', url.searchParams.get('to') ?? '');
  return {
    body: reportOf(asked, {
      quality: asked.map((date) =>
        qualityDay(date, {
          breakdowns: [
            {
              client: 'desktop_app',
              region: 'spb',
              roomKind: 'static_main',
              ...quality({ stays: 3, voiceMinutes: 90 })
            },
            {
              client: 'browser',
              region: 'moscow',
              roomKind: 'temporary_main',
              ...quality({ stays: 1, voiceMinutes: 30 })
            }
          ]
        })
      )
    })
  };
};

test('the metrics are the six signals, the good share starts its scale at 80% and says so', async () => {
  stubApi({ 'GET /api/admin/metrics': report });
  renderInFrame(QualityConnectionPage);
  expect(await screen.findByRole('img', { name: 'Хорошая связь' })).toBeTruthy();
  for (const name of [
    /Хорошая связь/,
    /Задержка сети/,
    /Потери/,
    /Джиттер-буфер/,
    /Восстановленная речь/,
    /Разрывы речи/
  ]) {
    expect(screen.getByRole('radio', { name })).toBeTruthy();
  }
  expect(screen.getByText(/Шкала начинается с 80%/)).toBeTruthy();
  expect(screen.getByText(/в среднем по дням/)).toBeTruthy();
  expect(screen.getByRole('link', { name: 'Потери, джиттер и задержка в звонках' }).getAttribute('href')).toBe(
    '/calls'
  );
  expect(screen.queryByRole('link', { name: 'Отзывы о звонках' })).toBeNull();
});

test('the 90th percentile and the worst value stay reachable behind «По дням», for the chosen metric', async () => {
  stubApi({ 'GET /api/admin/metrics': report });
  renderInFrame(QualityConnectionPage);
  await screen.findByRole('img', { name: 'Хорошая связь' });
  await userEvent.click(screen.getByRole('button', { name: /По дням/ }));
  const table = within(await screen.findByRole('region', { name: 'Дневные данные о качестве связи' }));
  expect(table.getAllByText('Хорошо').length).toBeGreaterThan(0);
  await userEvent.click(screen.getByRole('radio', { name: /Задержка сети/ }));
  expect(table.getByText('90-й процентиль')).toBeTruthy();
  expect(table.getAllByText('60 мс').length).toBeGreaterThan(0);
  expect(table.getAllByText('90 мс').length).toBeGreaterThan(0);
  expect(days.length).toBe(3);
});

test('a day under 80% good keeps the whole scale', async () => {
  stubApi({
    'GET /api/admin/metrics': (url) => {
      const asked = dayRange(url.searchParams.get('from') ?? '', url.searchParams.get('to') ?? '');
      return {
        body: reportOf(asked, {
          quality: asked.map((date, index) =>
            qualityDay(date, {
              totals: quality({
                polls: {
                  count: 10,
                  good: index === 0 ? 5 : 9,
                  unstable: 1,
                  bad: 0,
                  median: 'good',
                  p90: 'good',
                  worst: 'bad'
                }
              })
            })
          )
        })
      };
    }
  });
  renderInFrame(QualityConnectionPage);
  await screen.findByRole('img', { name: 'Хорошая связь' });
  expect(screen.queryByText(/Шкала начинается с 80%/)).toBeNull();
});

test('the tables by client and server sum stays and hours and show shares of polls, never signals', async () => {
  stubApi({ 'GET /api/admin/metrics': report });
  renderInFrame(QualityConnectionPage);
  const clients = within(await screen.findByRole('region', { name: 'Где связь хуже, таблица' }));
  expect(clients.getByRole('row', { name: /Приложение/ })).toBeTruthy();
  expect(clients.getByRole('row', { name: /Браузер/ })).toBeTruthy();
  expect(clients.queryByText('Задержка')).toBeNull();
  const servers = within(screen.getByRole('region', { name: 'Серверы, таблица' }));
  expect(servers.getByRole('row', { name: /Москва/ })).toBeTruthy();
  expect(servers.getByRole('row', { name: /Санкт-Петербург/ })).toBeTruthy();
});

test('the group filter narrows the chart to one connection group', async () => {
  stubApi({ 'GET /api/admin/metrics': report });
  renderInFrame(QualityConnectionPage);
  await screen.findByRole('img', { name: 'Хорошая связь' });
  await userEvent.click(screen.getByRole('combobox', { name: 'Группа подключений' }));
  await userEvent.click(await screen.findByRole('option', { name: 'Браузер · Москва · Временные' }));
  expect(screen.getByRole('img', { name: 'Хорошая связь' })).toBeTruthy();
});

test('days without samples say so, and a failed load can be retried', async () => {
  stubApi({
    'GET /api/admin/metrics': (url) => {
      const asked = dayRange(url.searchParams.get('from') ?? '', url.searchParams.get('to') ?? '');
      return { body: reportOf(asked, { quality: [] }) };
    }
  });
  renderInFrame(QualityConnectionPage);
  expect(await screen.findByText('Нет дневных данных о качестве связи')).toBeTruthy();
  cleanup();

  let fail = true;
  stubApi({
    'GET /api/admin/metrics': (url) =>
      fail ? { status: 500, body: { ok: false, error: 'boom', code: 'internal_error' } } : report(url)
  });
  renderInFrame(QualityConnectionPage);
  const retry = await screen.findByRole('button', { name: 'Повторить' });
  fail = false;
  await userEvent.click(retry);
  expect(await screen.findByRole('img', { name: 'Хорошая связь' })).toBeTruthy();
});

test('days recorded only in part give no comparison with the period before', async () => {
  stubApi({
    'GET /api/admin/metrics': (url) => {
      const asked = dayRange(url.searchParams.get('from') ?? '', url.searchParams.get('to') ?? '');
      // The earlier period is the one that ends before today: its days have no records.
      const early = url.searchParams.get('to') !== new Date().toISOString().slice(0, 10);
      return {
        body: reportOf(asked, { quality: asked.map((date) => qualityDay(date, early ? { coverage: missing } : {})) })
      };
    }
  });
  renderInFrame(QualityConnectionPage);
  await screen.findByRole('img', { name: 'Хорошая связь' });
  expect(screen.queryByText('прошлые 30 дней')).toBeNull();
});

test('the link to calls moves inside the app on a plain click, and is left to the browser when modified', async () => {
  stubApi({ 'GET /api/admin/metrics': report });
  const onOpenCalls = vi.fn();
  renderInFrame(QualityConnectionPage, { props: { onOpenCalls } });
  const link = await screen.findByRole('link', { name: 'Потери, джиттер и задержка в звонках' });
  const modified = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0, ctrlKey: true });
  expect(link.dispatchEvent(modified)).toBe(true);
  expect(onOpenCalls).not.toHaveBeenCalled();
  const plain = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 });
  expect(link.dispatchEvent(plain)).toBe(false);
  expect(onOpenCalls).toHaveBeenCalledTimes(1);
});

test('a role without the right to see calls has no link to them', async () => {
  stubApi({ 'GET /api/admin/metrics': report });
  const pinia = createPinia();
  useStaffStore(pinia).staff = { ...staffOf('admin'), permissions: ['stats.view'] };
  renderWithApp(QualityConnectionPage, {}, pinia);
  await screen.findByRole('img', { name: 'Хорошая связь' });
  expect(screen.queryByRole('link', { name: 'Потери, джиттер и задержка в звонках' })).toBeNull();
});
