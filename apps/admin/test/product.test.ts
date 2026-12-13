// The audience pages: the last 30 days on arrival, a ready-made span or one's own,
// chosen in the page header, reloads them, the cohorts have their page, and a
// failure shows its notice.

import { cleanup, screen, waitFor, within } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test } from 'vitest';
import AudienceActivityPage from '../src/pages/audience/AudienceActivityPage.vue';
import AudienceRetentionPage from '../src/pages/audience/AudienceRetentionPage.vue';
import { stubApi } from './helpers/api.ts';
import { renderInFrame } from './helpers/render-in-frame.ts';
import { stubChartBox } from './helpers/chart-box.ts';
import { dayRange } from '../src/pages/day-series.ts';
import { reportOf } from './helpers/metrics-report-fixture.ts';
import { denied, must, product } from './helpers/stats-fixtures.ts';

// The report answers for the days asked, as the API does.
const metrics = (url: URL) => ({
  body: reportOf(dayRange(url.searchParams.get('from') ?? '2026-10-15', url.searchParams.get('to') ?? '2026-10-16'))
});

let restoreChartBox = () => {};
beforeEach(() => {
  restoreChartBox = stubChartBox();
});
afterEach(() => {
  cleanup();
  restoreChartBox();
});

test('the activity page loads the last 30 days, a ready-made span reloads it, and so does one of its own', async () => {
  const calls = stubApi({ 'GET /api/admin/product': { body: product }, 'GET /api/admin/metrics': metrics });
  renderInFrame(AudienceActivityPage);

  expect(await screen.findByRole('img', { name: 'Люди за день' })).toBeTruthy();
  // Every group of metrics is one tab away, and a metric of the product days is reachable.
  await userEvent.click(screen.getByRole('tab', { name: 'Аккаунты' }));
  await userEvent.click(await screen.findByRole('radio', { name: /Активные аккаунты/ }));
  expect(screen.getByRole('img', { name: 'Активные аккаунты' })).toBeTruthy();
  expect(screen.getByText(/Учёт идёт с 15\.10\.2026\./)).toBeTruthy();
  await userEvent.click(screen.getByRole('tab', { name: 'Комнаты и онлайн' }));
  await userEvent.click(await screen.findByRole('radio', { name: /Пик аккаунтов онлайн/ }));
  expect(screen.getByRole('img', { name: 'Пик аккаунтов онлайн' })).toBeTruthy();
  // The period before is asked for too, to set beside it: look for the request of the chosen days.
  const asked = (from: string, to?: string) =>
    calls.some(
      ({ url }) =>
        url.pathname === '/api/admin/product' &&
        url.searchParams.get('from') === from &&
        (to === undefined || url.searchParams.get('to') === to)
    );

  // The period control sits in the page header, showing the span in few words.
  await userEvent.click(screen.getByRole('button', { name: '30 дней' }));
  const choices = within(await screen.findByRole('group', { name: 'Готовые периоды' }));
  expect(choices.getByRole('button', { name: '30 дней', pressed: true })).toBeTruthy();
  await userEvent.click(choices.getByRole('button', { name: 'Всё время' }));
  await waitFor(() => expect(asked('2000-01-01')).toBe(true));
  // Choosing closes the list; the button now says the choice.
  expect(screen.queryByRole('dialog')).toBeNull();

  await userEvent.click(screen.getByRole('button', { name: 'Всё время' }));
  const dialog = await screen.findByRole('dialog', { name: 'Период' });
  expect(within(dialog).getByRole('button', { name: 'Всё время', pressed: true })).toBeTruthy();
  const [from, to] = within(dialog).getAllByDisplayValue(/\d{4}-\d{2}-\d{2}/);
  await userEvent.clear(must(from, 'the from field'));
  await userEvent.type(must(from, 'the from field'), '2026-10-20');
  await userEvent.clear(must(to, 'the to field'));
  await userEvent.type(must(to, 'the to field'), '2026-10-01');
  await userEvent.click(within(dialog).getByRole('button', { name: 'Показать' }));
  expect(within(dialog).getByRole('alert').textContent).toContain('раньше конца');

  await userEvent.clear(must(from, 'the from field'));
  await userEvent.type(must(from, 'the from field'), '2026-10-01');
  await userEvent.clear(must(to, 'the to field'));
  await userEvent.type(must(to, 'the to field'), '2026-10-10');
  expect(within(dialog).queryByRole('alert')).toBeNull();
  await userEvent.click(within(dialog).getByRole('button', { name: 'Показать' }));
  await waitFor(() => expect(asked('2026-10-01', '2026-10-10')).toBe(true));
  const own = screen.getByRole('button', { name: 'Период: 01.10.2026 — 10.10.2026' });
  expect(own).toBeTruthy();
  // No ready-made span is chosen while one's own is.
  await userEvent.click(own);
  const reopened = within(await screen.findByRole('dialog', { name: 'Период' }));
  expect(reopened.queryByRole('button', { pressed: true })).toBeNull();
});

test('the cohort table says so when there are no accounts yet', async () => {
  stubApi({ 'GET /api/admin/product': { body: { ...product, retention: [] } }, 'GET /api/admin/metrics': metrics });
  renderInFrame(AudienceRetentionPage);
  expect(await screen.findByText('Пока нет аккаунтов.')).toBeTruthy();
  expect(screen.queryByRole('region', { name: 'Возвращаемость по неделе регистрации' })).toBeNull();
});

test('a role the section is not for is told so, and a failed load can be retried', async () => {
  stubApi({ 'GET /api/admin/product': denied });
  renderInFrame(AudienceActivityPage);
  expect((await screen.findAllByText('Этот раздел недоступен вашей роли.')).length).toBeGreaterThan(0);
  cleanup();

  let fail = true;
  stubApi({
    'GET /api/admin/product': () =>
      fail ? { status: 500, body: { ok: false, error: 'boom', code: 'internal_error' } } : { body: product },
    'GET /api/admin/metrics': metrics
  });
  renderInFrame(AudienceActivityPage);
  // The days have a notice of their own while the report's people are already shown.
  const retry = await screen.findByRole('button', { name: 'Повторить' });
  expect(await screen.findByRole('img', { name: 'Люди за день' })).toBeTruthy();
  fail = false;
  await userEvent.click(must(retry, 'the retry button'));
  await userEvent.click(await screen.findByRole('tab', { name: 'Аккаунты' }));
  expect(await screen.findByRole('radio', { name: /Регистрации/ })).toBeTruthy();
});

test('the retention page shows the registration weeks with their returns and the note on when counting began', async () => {
  stubApi({ 'GET /api/admin/product': { body: product }, 'GET /api/admin/metrics': metrics });
  renderInFrame(AudienceRetentionPage);
  const cohort = await screen.findByRole('row', { name: /12 октября/ });
  expect(within(cohort).getByText('67%')).toBeTruthy();
  expect(screen.getAllByText(/Учёт идёт с 15\.10\.2026\./).length).toBeGreaterThan(0);
});
