import { cleanup, screen } from '@testing-library/vue';
import { afterEach, expect, test } from 'vitest';
import ProductAcquisition from '../src/pages/product/ProductAcquisition.vue';
import { stubApi } from './helpers/api.ts';
import { renderAsStaff } from './helpers/render.ts';

afterEach(cleanup);

test('acquisition shows the click count and the distinct-visit rate in the selected scope', async () => {
  const calls = stubApi({
    'GET /api/admin/metrics/acquisition': {
      body: {
        ok: true,
        available: true,
        from: '2026-07-01',
        to: '2026-07-10',
        trackingSince: '2026-07-04',
        partial: true,
        coveredDays: 4,
        provisional: false,
        pageviews: 11,
        visits: 4,
        sources: [{ source: 'search', visits: 3 }],
        download: { clicks: 7, visits: 2, rate: 0.5 },
        openInBrowser: { clicks: 1, visits: 1, rate: 0.25 }
      }
    }
  });
  renderAsStaff(ProductAcquisition, {
    props: { range: { kind: 'preset', id: '30d' } }
  });
  expect(
    await screen.findByText('2026-07-04 — 2026-07-10 · МСК · Неполные данные (дней со статистикой: 4)')
  ).toBeTruthy();
  expect(screen.getByText('Поиск')).toBeTruthy();
  expect(screen.getByText('Скачать')).toBeTruthy();
  expect(screen.getByText('7')).toBeTruthy();
  expect(screen.getByText(/2 из 4 визитов · 50/)).toBeTruthy();
  expect(screen.getByText(/1 из 4 визитов · 25/)).toBeTruthy();
  expect(calls.find(({ url }) => url.pathname.endsWith('/acquisition'))?.url.searchParams.get('from')).toBeTruthy();
});

test('an unavailable database is shown without a zero-visit summary', async () => {
  stubApi({ 'GET /api/admin/metrics/acquisition': { body: { ok: true, available: false } } });
  renderAsStaff(ProductAcquisition, { props: { range: { kind: 'preset', id: '30d' } } });
  expect(await screen.findByText('Статистика сайта недоступна')).toBeTruthy();
  expect(screen.queryByText('Визиты')).toBeNull();
});
