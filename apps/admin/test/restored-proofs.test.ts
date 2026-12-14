// Proofs the old product page had and the redesign must keep: cohort zeroes, missing data and small-cohort privacy
// in the retention table, and the daily quality table with its coverage words, signal and connection group.

import { cleanup, screen, within } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test } from 'vitest';
import type { QualityTotals } from '@voiceroom/shared/contracts/metrics';
import AudienceRetentionPage from '../src/pages/audience/AudienceRetentionPage.vue';
import QualityConnectionPage from '../src/pages/quality/QualityConnectionPage.vue';
import { stubApi } from './helpers/api.ts';
import { stubChartBox } from './helpers/chart-box.ts';
import { coverage, cohort, missing, quality, qualityDay, reportOf } from './helpers/metrics-report-fixture.ts';
import { renderInFrame } from './helpers/render-in-frame.ts';
import { product } from './helpers/stats-fixtures.ts';

let restoreChartBox = () => {};
beforeEach(() => {
  restoreChartBox = stubChartBox();
});
afterEach(() => {
  cleanup();
  restoreChartBox();
});

test('a small cohort shows counts and a zero stays a zero, while a cohort nobody recorded shows nothing', async () => {
  stubApi({
    'GET /api/admin/product': { body: product },
    'GET /api/admin/metrics': {
      body: reportOf(['2026-12-07'], {
        retention: [
          // Four people: counts only, never a percent, and no one came back is "0 из 4", not an empty cell.
          cohort('2026-11-16', 4, {
            windows: {
              w1: { retained: 2, rate: null, coverage },
              w2: { retained: 0, rate: null, coverage },
              w4: { retained: null, rate: null, coverage: missing }
            }
          }),
          // A week nobody recorded: no size, no numbers.
          cohort('2026-11-23', 0, { coverage: missing }),
          cohort('2026-11-30', 20)
        ]
      })
    }
  });
  renderInFrame(AudienceRetentionPage);
  const table = within(await screen.findByRole('region', { name: 'Возвращаемость людей' }));
  expect(table.getByText('2 из 4')).toBeTruthy();
  expect(table.getByText('0 из 4')).toBeTruthy();
  expect(table.getByText('50%')).toBeTruthy();
  const unrecorded = table.getByRole('row', { name: /23 ноября/ });
  expect(within(unrecorded).getAllByText('—').length).toBeGreaterThan(0);
  expect(within(unrecorded).queryByText(/из|%/)).toBeNull();
  // The 4-person cohort never gets a percent of its own.
  expect(within(table.getByRole('row', { name: /16 ноября/ })).queryByText(/%/)).toBeNull();
});

const distribution = { count: 4, median: 25, p90: 37, worst: 40 };
const totals: QualityTotals = quality({
  stays: 3,
  voiceMinutes: 21,
  sampledMinutes: 5,
  signals: {
    uplinkLossPct: distribution,
    jitterBufferMs: distribution,
    rttMs: distribution,
    concealedPct: distribution,
    gapsPerMin: distribution
  }
});

test('the daily quality table says what each day is, follows the chosen signal and the connection group', async () => {
  stubApi({
    'GET /api/admin/metrics': (url) => ({
      body: reportOf([url.searchParams.get('to') ?? '2026-12-08'], {
        quality: [
          qualityDay('2026-12-06', { frozen: true, coverage: missing, totals, breakdowns: [] }),
          qualityDay('2026-12-07', { frozen: true, totals, breakdowns: [] }),
          qualityDay('2026-12-08', {
            coverage: { ...coverage, provisional: true },
            totals,
            breakdowns: [{ ...totals, stays: 1, client: 'desktop_app', region: 'moscow', roomKind: 'static_main' }]
          })
        ]
      })
    })
  });
  renderInFrame(QualityConnectionPage);
  await screen.findByRole('img', { name: 'Хорошая связь' });
  await userEvent.click(screen.getByRole('button', { name: /По дням/ }));
  const table = within(await screen.findByRole('region', { name: 'Дневные данные о качестве связи' }));
  expect(table.getByText('Сохранено')).toBeTruthy();
  expect(table.getByText('Предварительно')).toBeTruthy();
  expect(table.getByText('Нет данных')).toBeTruthy();
  expect(table.getAllByText('21')).toHaveLength(3);

  await userEvent.click(screen.getByRole('radio', { name: /Задержка сети/ }));
  expect(screen.getByRole('img', { name: 'Задержка сети' })).toBeTruthy();
  expect(table.getAllByText('37 мс')).toHaveLength(3);

  await userEvent.click(screen.getByRole('combobox', { name: 'Группа подключений' }));
  await userEvent.click(await screen.findByRole('option', { name: 'Приложение · Москва · Постоянные' }));
  expect(table.getAllByText('37 мс')).toHaveLength(1);
});
