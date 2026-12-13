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
import { denied, must, product } from './helpers/stats-fixtures.ts';

let restoreChartBox = () => {};
beforeEach(() => {
  restoreChartBox = stubChartBox();
});
afterEach(() => {
  cleanup();
  restoreChartBox();
});

test('the activity page loads the last 30 days, a ready-made span reloads it, and so does one of its own', async () => {
  const calls = stubApi({ 'GET /api/admin/product': { body: product } });
  renderInFrame(AudienceActivityPage);

  expect(await screen.findByRole('img', { name: 'Активные аккаунты' })).toBeTruthy();
  expect(screen.getByRole('img', { name: 'Пики онлайна за день' })).toBeTruthy();
  expect(screen.getAllByText(/Учёт идёт с 15\.10\.2026\./).length).toBeGreaterThan(0);
  const last = () =>
    must(
      calls.findLast(({ url }) => url.pathname === '/api/admin/product'),
      'a request'
    ).url.searchParams;

  // The period control sits in the page header, showing the span in few words.
  await userEvent.click(screen.getByRole('button', { name: '30 дней' }));
  const choices = within(await screen.findByRole('group', { name: 'Готовые периоды' }));
  expect(choices.getByRole('button', { name: '30 дней', pressed: true })).toBeTruthy();
  await userEvent.click(choices.getByRole('button', { name: 'Всё время' }));
  await waitFor(() => expect(last().get('from')).toBe('2000-01-01'));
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
  await waitFor(() => expect(last().get('to')).toBe('2026-10-10'));
  expect(last().get('from')).toBe('2026-10-01');
  const own = screen.getByRole('button', { name: 'Период: 01.10.2026 — 10.10.2026' });
  expect(own).toBeTruthy();
  // No ready-made span is chosen while one's own is.
  await userEvent.click(own);
  const reopened = within(await screen.findByRole('dialog', { name: 'Период' }));
  expect(reopened.queryByRole('button', { pressed: true })).toBeNull();
});

test('the cohort table says so when there are no accounts yet', async () => {
  stubApi({ 'GET /api/admin/product': { body: { ...product, retention: [] } } });
  renderInFrame(AudienceRetentionPage);
  expect(await screen.findByText('Пока нет аккаунтов.')).toBeTruthy();
  expect(screen.queryByRole('table')).toBeNull();
});

test('a role the section is not for is told so, and a failed load can be retried', async () => {
  stubApi({ 'GET /api/admin/product': denied });
  renderInFrame(AudienceActivityPage);
  expect((await screen.findAllByText('Этот раздел недоступен вашей роли.')).length).toBeGreaterThan(0);
  cleanup();

  let fail = true;
  stubApi({
    'GET /api/admin/product': () =>
      fail ? { status: 500, body: { ok: false, error: 'boom', code: 'internal_error' } } : { body: product }
  });
  renderInFrame(AudienceActivityPage);
  // The report and the days each have their notice; the days' is the last.
  const retry = (await screen.findAllByRole('button', { name: 'Повторить' })).at(-1);
  fail = false;
  await userEvent.click(must(retry, 'the retry button'));
  expect(await screen.findByRole('img', { name: 'Активные аккаунты' })).toBeTruthy();
});

test('the retention page shows the registration weeks with their returns and the note on when counting began', async () => {
  stubApi({ 'GET /api/admin/product': { body: product } });
  renderInFrame(AudienceRetentionPage);
  const cohort = await screen.findByRole('row', { name: /с 12\.10/ });
  expect(within(cohort).getByText('67%')).toBeTruthy();
  expect(screen.getAllByText(/Учёт идёт с 15\.10\.2026\./).length).toBeGreaterThan(0);
});
