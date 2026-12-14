// The audience pages on a made-up report: what the activity explorer offers and compares, how the
// retention table hides small cohorts and unfinished windows, and what a missing answer leaves out.

import { cleanup, screen, within } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import AudienceActivityPage from '../src/pages/audience/AudienceActivityPage.vue';
import AudienceRetentionPage from '../src/pages/audience/AudienceRetentionPage.vue';
import { dayRange } from '../src/pages/day-series.ts';
import { stubApi } from './helpers/api.ts';
import { stubChartBox } from './helpers/chart-box.ts';
import { coverage, cohort, missing, reportOf, week } from './helpers/metrics-report-fixture.ts';
import { renderInFrame } from './helpers/render-in-frame.ts';
import { day, product } from './helpers/stats-fixtures.ts';

let restoreChartBox = () => {};
beforeEach(() => {
  restoreChartBox = stubChartBox();
});
afterEach(() => {
  cleanup();
  restoreChartBox();
});

const metricsFor = (url: URL) => ({
  body: reportOf(dayRange(url.searchParams.get('from') ?? '2026-12-07', url.searchParams.get('to') ?? '2026-12-08'))
});

test('the activity explorer offers every series in its groups', async () => {
  stubApi({ 'GET /api/admin/product': { body: product }, 'GET /api/admin/metrics': metricsFor });
  renderInFrame(AudienceActivityPage);
  await screen.findByRole('img', { name: 'Люди за день' });
  const radios = () =>
    screen.getAllByRole('radio').map((radio) => radio.getAttribute('aria-label') ?? radio.textContent);
  expect(screen.getAllByRole('radio', { name: /^(Люди|Аккаунты) за/ })).toHaveLength(6);
  expect(radios().length).toBeGreaterThan(5);

  await userEvent.click(screen.getByRole('tab', { name: 'Аккаунты' }));
  for (const name of [
    /Регистрации/,
    /Всего аккаунтов/,
    /Активные аккаунты/,
    /Из них в приложении/,
    /Из них в браузере/,
    /Из них с телефона/,
    /Заходили за 7 дней/,
    /Заходили за 30 дней/
  ]) {
    expect(await screen.findByRole('radio', { name })).toBeTruthy();
  }
  await userEvent.click(screen.getByRole('tab', { name: 'Разговоры' }));
  for (const name of [
    /Часы в войсе: аккаунты/,
    /Часы в войсе: гости/,
    /Заходы в войс/,
    /Аккаунтов в войсе/,
    /Сообщения в комнатах/,
    /Сообщения в личке/
  ]) {
    expect(await screen.findByRole('radio', { name })).toBeTruthy();
  }
  await userEvent.click(screen.getByRole('tab', { name: 'Комнаты и онлайн' }));
  for (const name of [
    /Постоянные комнаты/,
    /Временные комнаты/,
    /Пик аккаунтов онлайн/,
    /Пик гостей онлайн/,
    /Пик в войсе/
  ]) {
    expect(await screen.findByRole('radio', { name })).toBeTruthy();
  }
});

test('the activity page ranks what people do over the last 7 days by their share of everyone', async () => {
  stubApi({ 'GET /api/admin/product': { body: product }, 'GET /api/admin/metrics': metricsFor });
  renderInFrame(AudienceActivityPage);
  const list = await screen.findByRole('list', { name: 'Что делают за 7 дней' });
  const rows = within(list).getAllByRole('listitem');
  // The last day's seven-day window: 69 people, all of whom spoke.
  expect(rows[0]?.textContent).toMatch(/Говорят дольше минуты\s*69\s*100\s?%/);
  expect(screen.getByText(/Один человек может быть в нескольких строках/)).toBeTruthy();
  // The weeks of live groups keep their room kinds under the week.
  const groups = screen.getByRole('region', { name: 'Живые группы по неделям' });
  expect(within(groups).getByText(/Постоянные: 3/)).toBeTruthy();
  expect(within(groups).getByText(/Временные: 1/)).toBeTruthy();
});

test('without the report the product days still show, and the report has its own notice', async () => {
  stubApi({
    'GET /api/admin/product': { body: { ...product, days: [day('2026-10-15', { newAccounts: 2 })] } },
    'GET /api/admin/metrics': { status: 500, body: { ok: false, error: 'boom', code: 'internal_error' } }
  });
  renderInFrame(AudienceActivityPage);
  expect(await screen.findByRole('button', { name: 'Повторить' })).toBeTruthy();
  expect(await screen.findByRole('radio', { name: /Регистрации/ })).toBeTruthy();
  expect(screen.queryByRole('tab', { name: 'Люди' })).toBeNull();
});

test('a day without records is no data, and an unrecorded week of groups says so', async () => {
  stubApi({
    'GET /api/admin/product': { body: product },
    'GET /api/admin/metrics': (url) => {
      const report = reportOf(dayRange(url.searchParams.get('from') ?? '', url.searchParams.get('to') ?? ''));
      return {
        body: {
          ...report,
          activity: report.activity.map((row) => ({
            ...row,
            windows: { ...row.windows, wau: { ...row.windows.wau, coverage: missing } }
          })),
          groups: [week('2026-12-07', { coverage: missing })]
        }
      };
    }
  });
  renderInFrame(AudienceActivityPage);
  await screen.findByRole('img', { name: 'Люди за день' });
  expect(screen.getAllByText('Нет данных').length).toBeGreaterThan(0);
  expect(screen.queryByRole('list', { name: 'Что делают за 7 дней' })).toBeNull();
});

test('retention averages are weighted by cohort size and hide percents of small cohorts', async () => {
  stubApi({
    'GET /api/admin/product': { body: product },
    'GET /api/admin/metrics': {
      body: reportOf(['2026-12-07'], {
        retention: [
          cohort('2026-11-23', 30, {
            windows: {
              w1: { retained: 15, rate: 0.5, coverage },
              w2: { retained: 10, rate: 10 / 30, coverage },
              w4: { retained: null, rate: null, coverage: missing }
            }
          }),
          cohort('2026-11-30', 10, {
            windows: {
              w1: { retained: 2, rate: 0.2, coverage },
              w2: { retained: null, rate: null, coverage },
              w4: { retained: null, rate: null, coverage: missing }
            }
          }),
          cohort('2026-12-07', 3, {
            windows: {
              w1: { retained: 1, rate: null, coverage: { ...coverage, provisional: true } },
              w2: { retained: null, rate: null, coverage },
              w4: { retained: null, rate: null, coverage: missing }
            }
          })
        ]
      })
    }
  });
  renderInFrame(AudienceRetentionPage);
  const table = within(await screen.findByRole('region', { name: 'Возвращаемость людей' }));
  // Weighted: 17 of 40 people, not the mean of 50% and 20%; the unfinished small cohort is left out.
  expect(await screen.findByText('43%')).toBeTruthy();
  expect(screen.getByText('В среднем за 2 недели')).toBeTruthy();
  // No four-week figure is known, so none is shown.
  expect(screen.queryByText('Через четыре недели')).toBeNull();
  expect(table.getByText('1 из 3')).toBeTruthy();
  expect(table.getByText('50%')).toBeTruthy();
  expect(table.getByText('предв.')).toBeTruthy();
  expect(table.getByText('Через 2 недели')).toBeTruthy();
});

test('retention with no cohorts says so, and the registration weeks still show', async () => {
  stubApi({
    'GET /api/admin/product': { body: product },
    'GET /api/admin/metrics': {
      body: reportOf(['2026-12-07'], { retention: [cohort('2026-12-07', 0, { coverage: missing })] })
    }
  });
  renderInFrame(AudienceRetentionPage);
  expect(await screen.findByText('Нет когорт за выбранный период')).toBeTruthy();
  expect(await screen.findByRole('row', { name: /12 октября/ })).toBeTruthy();
});

test('an empty heat cell is explained to a screen reader, not left a bare dash', async () => {
  stubApi({
    'GET /api/admin/product': { body: product },
    'GET /api/admin/metrics': {
      body: reportOf(['2026-12-07'], {
        retention: [
          cohort('2026-12-07', 20, {
            windows: {
              w1: { retained: 10, rate: 0.5, coverage },
              w2: { retained: null, rate: null, coverage },
              w4: { retained: null, rate: null, coverage: missing }
            }
          })
        ]
      })
    }
  });
  renderInFrame(AudienceRetentionPage);
  const table = within(await screen.findByRole('region', { name: 'Возвращаемость людей' }));
  expect(table.getAllByText('неделя ещё не закончилась или не учтена').length).toBeGreaterThan(0);
  const cell = table.getAllByText('неделя ещё не закончилась или не учтена')[0]?.closest('td');
  expect(cell?.textContent).toContain('неделя ещё не закончилась');
});

test('the retention page loads the product days once, the activity page also the period before', async () => {
  const productCalls = (calls: ReturnType<typeof stubApi>) =>
    calls.filter(({ url }) => url.pathname === '/api/admin/product').length;
  const retention = stubApi({ 'GET /api/admin/product': { body: product }, 'GET /api/admin/metrics': metricsFor });
  renderInFrame(AudienceRetentionPage);
  await screen.findByRole('region', { name: 'Возвращаемость по неделе регистрации' });
  expect(productCalls(retention)).toBe(1);
  cleanup();

  const activity = stubApi({ 'GET /api/admin/product': { body: product }, 'GET /api/admin/metrics': metricsFor });
  renderInFrame(AudienceActivityPage);
  await screen.findByRole('img', { name: 'Люди за день' });
  await vi.waitFor(() => expect(productCalls(activity)).toBe(2));
});

test('«Что делают» counts the day, the 7 days or the 30 days, each against its own people', async () => {
  stubApi({ 'GET /api/admin/product': { body: product }, 'GET /api/admin/metrics': metricsFor });
  renderInFrame(AudienceActivityPage);
  expect(await screen.findByRole('list', { name: 'Что делают за 7 дней' })).toBeTruthy();
  const choice = screen.getByRole('radiogroup', { name: 'За какой срок' });
  expect(within(choice).getByRole('radio', { name: '7 дней', checked: true })).toBeTruthy();

  await userEvent.click(within(choice).getByRole('radio', { name: 'День' }));
  const day = within(screen.getByRole('list', { name: 'Что делают за день' })).getAllByRole('listitem');
  // The last day of the fixture: 39 people in the daily window, all of whom spoke.
  expect(day[0]?.textContent).toMatch(/Говорят дольше минуты\s*39\s*100\s?%/);
  expect(screen.getByText(/Доля из 39 чел\. за день/)).toBeTruthy();

  await userEvent.click(within(choice).getByRole('radio', { name: '30 дней' }));
  const month = within(screen.getByRole('list', { name: 'Что делают за 30 дней' })).getAllByRole('listitem');
  expect(month[0]?.textContent).toMatch(/Говорят дольше минуты\s*119\s*100\s?%/);
});
