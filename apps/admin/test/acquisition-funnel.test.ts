// The funnel page of the acquisition section: the steps from link to conversation as shares of the first, the
// registration figures, sources and creators of the chosen week, and one note on what is known.

import { cleanup, screen, within } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test, vi } from 'vitest';
import type { MetricsConversion, MetricsReport } from '@voiceroom/shared/contracts/metrics';
import AcquisitionFunnelPage from '../src/pages/acquisition/AcquisitionFunnelPage.vue';
import { stubApi } from './helpers/api.ts';
import { renderAsStaff } from './helpers/render.ts';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const coverage = {
  from: '2026-11-30T00:00:00+03:00',
  through: '2026-12-07T00:00:00+03:00',
  observedFrom: '2026-11-30T00:00:00+03:00',
  observedThrough: '2026-12-06T12:00:00+03:00',
  partial: false,
  provisional: false
};
const creator = { roomsCreated: 3, guestArrivals: 25, guestJoins: 19, linkedRegistrations: 2 };
const week = (date: string, over: Partial<MetricsConversion> = {}): MetricsConversion => ({
  date,
  asOf: '2026-12-08T00:00:00+03:00',
  frozen: false,
  matureAt: '2027-01-06T21:00:00Z',
  coverage: {
    ...coverage,
    legacyClientsUntracked: true,
    sightings: 200,
    identifiedSightings: 190,
    linkOpens: 184,
    identifiedLinkOpens: 171,
    attempts: 139,
    identifiedAttempts: 132
  },
  funnel: { entries: 184, attempts: 139, admissions: 121, activations: 78 },
  registration: { afterActivation: 10, withoutActivation: 4 },
  sources: { invite: 7, public_site_cta: 3, desktop: 0, direct: 1, campaign: 0, unknown: 0 },
  virality: { knownCreators: creator, unknownCreators: { ...creator, roomsCreated: 1 }, creators: [creator] },
  ...over
});
const report = (conversion: MetricsConversion[]) =>
  ({
    ok: true,
    from: '2026-11-30',
    to: '2026-12-13',
    timezone: 'Europe/Moscow',
    definitionVersion: 1,
    groups: [],
    previousComparable: null,
    activity: [],
    connected: [],
    retention: [],
    conversion
  }) satisfies MetricsReport;
const flat = (node: HTMLElement) => node.textContent.replace(/\s+/g, ' ').trim();

test('the steps are columns with their share of the first, and registrations follow', async () => {
  stubApi({ 'GET /api/admin/metrics': { body: report([week('2026-11-30')]) } });
  renderAsStaff(AcquisitionFunnelPage);
  const steps = await screen.findByRole('list', { name: 'От ссылки до разговора' });
  expect(
    within(steps)
      .getAllByRole('listitem')
      .map((item) => flat(item))
  ).toEqual([
    '184 Открыли ссылку',
    '139 76% Попытались войти',
    '121 66% Подключились',
    '78 42% Провели 5 минут вместе'
  ]);
  const registrations = screen.getByLabelText('Регистрация');
  expect(flat(registrations)).toContain('10 из 78');
  expect(flat(registrations)).toMatch(/Зарегистрировались без совместного войса\s?4/);

  const sources = screen.getByRole('list', { name: 'Источники регистраций' });
  expect(
    within(sources)
      .getAllByRole('listitem')
      .map((item) => flat(item))
  ).toEqual(['Приглашение 7 64%', 'Кнопка на сайте 3 27%', 'Прямой вход 1 9%']);
  expect(screen.getByText('Всего 11')).toBeTruthy();
});

test('creators are a table of four columns with known, unknown and individual creators', async () => {
  stubApi({ 'GET /api/admin/metrics': { body: report([week('2026-11-30')]) } });
  renderAsStaff(AcquisitionFunnelPage);
  const table = await screen.findByRole('region', { name: 'Приглашения и рост по создателям' });
  const rows = within(table)
    .getAllByRole('row')
    .map((row) => [...row.querySelectorAll('th, td')].map((cell) => cell.textContent.trim()));
  expect(rows).toEqual([
    ['Создатели', 'Комнаты', 'Гости', 'В войсе', 'Регистрации'],
    ['Известные создатели', '3', '25', '19', '2'],
    ['Неизвестные создатели', '1', '25', '19', '2'],
    ['Создатель 1', '3', '25', '19', '2']
  ]);
});

test('one note ends the page: coverage, the closing window and how many opens were identified', async () => {
  const provisional = week('2026-11-30');
  provisional.coverage.provisional = true;
  provisional.coverage.partial = true;
  stubApi({ 'GET /api/admin/metrics': { body: report([provisional]) } });
  renderAsStaff(AcquisitionFunnelPage);
  const note = await screen.findByText(/Опознаны 171 из 184 открытий и 132 из 139 попыток/);
  expect(note.textContent).toMatch(/Предварительно/);
  expect(note.textContent).toMatch(/Неполный учёт/);
  expect(note.textContent).toMatch(/Последнее окно закроется/);
  expect(screen.getAllByText(/Последнее окно закроется/)).toHaveLength(1);
});

test('the week picker switches the week, the newest first', async () => {
  stubApi({
    'GET /api/admin/metrics': {
      body: report([
        week('2026-11-30'),
        week('2026-12-07', { funnel: { entries: 40, attempts: 30, admissions: 20, activations: 10 } })
      ])
    }
  });
  renderAsStaff(AcquisitionFunnelPage);
  const steps = await screen.findByRole('list', { name: 'От ссылки до разговора' });
  expect(within(steps).getByText('Открыли ссылку').parentElement?.textContent).toContain('40');
  await userEvent.click(screen.getByRole('combobox', { name: 'Неделя входа' }));
  const options = screen.getAllByRole('option').map((option) => option.textContent.trim());
  expect(options).toEqual(['Неделя с 7 декабря', 'Неделя с 30 ноября']);
  await userEvent.click(screen.getByRole('option', { name: 'Неделя с 30 ноября' }));
  expect(within(await screen.findByRole('list', { name: 'От ссылки до разговора' })).getByText('184')).toBeTruthy();
});

test('a week without any entries divides by nothing and a week without coverage says so', async () => {
  const empty = week('2026-12-07', {
    funnel: { entries: 0, attempts: 0, admissions: 0, activations: 0 },
    registration: { afterActivation: 0, withoutActivation: 0 },
    sources: { invite: 0, public_site_cta: 0, desktop: 0, direct: 0, campaign: 0, unknown: 0 },
    virality: { knownCreators: creator, unknownCreators: creator, creators: null }
  });
  stubApi({ 'GET /api/admin/metrics': { body: report([week('2026-11-30'), empty]) } });
  renderAsStaff(AcquisitionFunnelPage);
  const steps = await screen.findByRole('list', { name: 'От ссылки до разговора' });
  expect(steps.textContent).not.toMatch(/NaN|Infinity|%/);
  expect(screen.getByText('Регистраций за эту неделю нет.')).toBeTruthy();
  expect(screen.getByText('Разбивка по создателям недоступна за эту неделю.')).toBeTruthy();
  expect(screen.queryByRole('list', { name: 'Источники регистраций' })).toBeNull();
});

test('a week without observed coverage shows no numbers', async () => {
  const missing = week('2026-11-30');
  missing.coverage.observedFrom = null;
  missing.coverage.observedThrough = null;
  stubApi({ 'GET /api/admin/metrics': { body: report([missing]) } });
  renderAsStaff(AcquisitionFunnelPage);
  expect(await screen.findByText('Нет данных о входах за эту неделю')).toBeTruthy();
  expect(screen.queryByRole('list', { name: 'От ссылки до разговора' })).toBeNull();
});

test('a range without weeks and a failed load are told apart', async () => {
  let failing = true;
  stubApi({
    'GET /api/admin/metrics': () =>
      failing ? { status: 500, body: { ok: false, error: 'down', code: 'internal_error' } } : { body: report([]) }
  });
  renderAsStaff(AcquisitionFunnelPage);
  expect(await screen.findByRole('alert')).toBeTruthy();
  failing = false;
  await userEvent.click(screen.getByRole('button', { name: 'Повторить' }));
  expect(await screen.findByText('Нет данных о входах за выбранный период')).toBeTruthy();
});
