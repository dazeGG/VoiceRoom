// The dashboard: what needs attention, who is in calls and today's figures, the week against the one before,
// the server at a glance, a refresh every half minute, and the notice when a load fails.

import { cleanup, screen, waitFor, within } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { LiveRoom, LiveRoomPeer, ProductStats } from '@voiceroom/shared/contracts/admin';
import OverviewPage from '../src/pages/OverviewPage.vue';
import { createPinia } from 'pinia';
import { moscowDay } from '../src/time-range.ts';
import { useStaffStore } from '../src/staff.store.ts';
import { staffOf, stubApi, type Reply } from './helpers/api.ts';
import { renderAsStaff, renderWithApp } from './helpers/render.ts';
import { stubChartBox } from './helpers/chart-box.ts';
import {
  DAY,
  HOUR,
  day,
  denied,
  mediaSample,
  must,
  overview,
  primaryNode,
  product,
  system
} from './helpers/stats-fixtures.ts';

let restoreChartBox = () => {};
beforeEach(() => {
  window.localStorage.clear();
  restoreChartBox = stubChartBox();
});
afterEach(() => {
  cleanup();
  restoreChartBox();
});

const NAV = { onOpenTab: vi.fn(), onOpenAccount: vi.fn(), onOpenCall: vi.fn() };

const routes = {
  'GET /api/admin/rooms': { body: { ok: true, rooms: [] } },
  'GET /api/admin/rooms/calls': { body: { ok: true, calls: [], next: null, keepDays: 90 } },
  'GET /api/admin/overview': { body: overview },
  'GET /api/admin/product': { body: product },
  'GET /api/admin/system': { body: system },
  'GET /api/admin/metrics/acquisition': { body: { ok: true, available: false } }
};

/** The fourteen finished days before the fixture's today (16 October): 20 accounts a day this week, 10 the week before. */
const keyOf = (offset: number) => new Date(Date.UTC(2026, 9, 16 + offset)).toISOString().slice(0, 10);
const twoWeeks: ProductStats = {
  ...product,
  from: keyOf(-14),
  to: keyOf(-1),
  days: Array.from({ length: 14 }, (_, index) =>
    day(keyOf(index - 14), {
      activeAccounts: index < 7 ? 10 : 20,
      newAccounts: index < 7 ? 1 : 2,
      voiceAccountHours: index < 7 ? 1 : 2,
      roomMessages: 5,
      directMessages: 1
    })
  )
};

const figure = (label: string) =>
  within(must(screen.getByText(label).closest<HTMLElement>('.admin-today__figure'), `the figure ${label}`));

test("today's figures, the week against the one before and the server are shown, and the days asked for are finished ones", async () => {
  const calls = stubApi({
    ...routes,
    'GET /api/admin/product': { body: twoWeeks },
    'GET /api/admin/overview': {
      body: {
        ...overview,
        today: {
          ...overview.today,
          voiceMinutesYesterday: 60,
          voiceMinutesLast7Days: 480,
          calls: 4,
          callsYesterday: 8,
          callsLast7Days: 31
        }
      }
    }
  });
  const onOpenTab = vi.fn();
  renderAsStaff(OverviewPage, { props: { ...NAV, onOpenTab } });

  await screen.findByText('сейчас онлайн');
  expect(figure('сейчас онлайн').getByText('5')).toBeTruthy();
  expect(figure('сейчас онлайн').getByText('и 2 гостевых подключения')).toBeTruthy();
  expect(figure('были активны').getByText('4')).toBeTruthy();
  expect(await figure('были активны').findByText('новых 1 · вчера 20')).toBeTruthy();
  // Four finished calls and the one going on.
  expect(figure('звонков').getByText('5')).toBeTruthy();
  expect(figure('звонков').getByText('идёт 1 · вчера 8 · за 7 дней 31')).toBeTruthy();
  expect(figure('в войсе').getByText('1,6 ч')).toBeTruthy();
  expect(figure('в войсе').getByText('вчера 1 ч · за 7 дней 8 ч')).toBeTruthy();

  const week = within(await screen.findByRole('region', { name: 'Неделя' }));
  expect(week.getByText('7 законченных дней, без сегодняшнего')).toBeTruthy();
  const list = week.getByRole('radiogroup', { name: 'Показатель недели' });
  expect(
    within(list).getByRole('radio', { name: 'Активные аккаунты', checked: true, description: '20 +100%' })
  ).toBeTruthy();
  // 7 days of 2 hours against 7 days of 1 hour.
  expect(within(list).getByRole('radio', { name: 'Часы в войсе', description: '14 ч +100%' })).toBeTruthy();
  expect(within(list).getByRole('radio', { name: 'Регистрации', description: '14 +100%' })).toBeTruthy();
  expect(within(list).getByRole('radio', { name: 'Сообщения', description: '42 без изменений' })).toBeTruthy();
  // No daily series of calls or visits is in any answer, so neither is a metric.
  expect(within(list).queryByRole('radio', { name: /Звонки|Визиты/ })).toBeNull();

  const server = within(screen.getByRole('region', { name: 'Сервер' }));
  expect(server.getByText('LiveKit работает')).toBeTruthy();
  expect(server.getByText(/Версия 2\.9\.0 · работает 3 ч 0 мин/)).toBeTruthy();
  // 75 of 80 GB is past the red line; 12.5% of the processor is not near any.
  expect(server.getByRole('progressbar', { name: 'Диск' }).classList.contains('ui-progress--error')).toBe(true);
  const cpu = server.getByRole('progressbar', { name: 'Процессор' });
  expect(cpu.classList.contains('ui-progress--error') || cpu.classList.contains('ui-progress--warning')).toBe(false);
  expect(server.getByText('Ответ API 18 мс')).toBeTruthy();
  expect(server.getByText('Ошибок 5xx за час: 2')).toBeTruthy();
  await userEvent.click(server.getByRole('button', { name: 'Подробнее' }));
  expect(onOpenTab).toHaveBeenLastCalledWith('system');

  // Two weeks of finished days for the comparison, and one hour for API errors.
  const productCall = must(
    calls.find((call) => call.url.pathname === '/api/admin/product'),
    'the product request'
  );
  const from = Date.parse(must(productCall.url.searchParams.get('from'), 'from'));
  const to = Date.parse(must(productCall.url.searchParams.get('to'), 'to'));
  expect((to - from) / DAY).toBe(13);
  // Today is not finished, so the last day asked for is yesterday.
  expect(productCall.url.searchParams.get('to')).toBe(moscowDay(Date.now() - DAY));
  const systemCall = must(
    calls.find((call) => call.url.pathname === '/api/admin/system'),
    'the system request'
  );
  expect(Number(systemCall.url.searchParams.get('to')) - Number(systemCall.url.searchParams.get('from'))).toBe(HOUR);
});

test('an amber meter marks a resource past 70% and a red one past 90%', async () => {
  stubApi({
    ...routes,
    'GET /api/admin/overview': {
      body: {
        ...overview,
        system: { ...must(overview.system, 'the sample'), cpuPct: 75, diskUsedBytes: 20 * 1024 ** 3 }
      }
    }
  });
  renderAsStaff(OverviewPage, { props: NAV });
  const server = within(await screen.findByRole('region', { name: 'Сервер' }));
  expect(server.getByRole('progressbar', { name: 'Процессор' }).classList.contains('ui-progress--warning')).toBe(true);
  expect(server.getByRole('progressbar', { name: 'Диск' }).classList.contains('ui-progress--warning')).toBe(false);
});

test('an API a release behind, with none of the optional figures, still gives honest figures', async () => {
  stubApi({ ...routes, 'GET /api/admin/product': { body: { ...product, days: [] } } });
  renderAsStaff(OverviewPage, { props: NAV });
  await screen.findByText('сейчас онлайн');
  // Calls today are not known: a dash, not a zero.
  expect(figure('звонков').getByText('—')).toBeTruthy();
  expect(figure('в войсе').getByText('1,6 ч')).toBeTruthy();
  expect(figure('в войсе').queryByText(/вчера|за 7 дней/)).toBeNull();
  // Days that the answer has none of are not measured: the week has no figure to compare.
  const week = within(await screen.findByRole('region', { name: 'Неделя' }));
  expect(await week.findByRole('radio', { name: 'Регистрации', description: 'Нет данных' })).toBeTruthy();
});

test('a failed read of the week says so and can be retried without hiding the rest', async () => {
  let fail = true;
  stubApi({
    ...routes,
    'GET /api/admin/product': () =>
      fail ? { status: 500, body: { ok: false, error: 'boom', code: 'internal_error' } } : { body: twoWeeks }
  });
  renderAsStaff(OverviewPage, { props: NAV });
  const week = within(await screen.findByRole('region', { name: 'Неделя' }));
  const retry = await week.findByRole('button', { name: 'Повторить' });
  expect(screen.getByText('сейчас онлайн')).toBeTruthy();
  fail = false;
  await userEvent.click(retry);
  expect(await week.findByRole('radiogroup', { name: 'Показатель недели' })).toBeTruthy();
});

test('visits join the week only when the site report has a value for each day', async () => {
  const visits = (date: string, count: number | null) => ({
    date,
    pageviews: null,
    visits: count,
    downloadClicks: null,
    browserClicks: null
  });
  const site = (days: unknown) => ({
    ok: true,
    available: true,
    from: keyOf(-14),
    to: keyOf(-1),
    trackingSince: keyOf(-14),
    provisional: false,
    pageviews: 0,
    visits: 0,
    ...(days === undefined ? {} : { days }),
    sources: [],
    download: { clicks: 0, visits: 0, rate: null },
    openInBrowser: { clicks: 0, visits: 0, rate: null }
  });
  stubApi({
    ...routes,
    'GET /api/admin/product': { body: twoWeeks },
    'GET /api/admin/metrics/acquisition': {
      body: site(Array.from({ length: 14 }, (_, index) => visits(keyOf(index - 14), index < 7 ? 5 : 10)))
    }
  });
  const view = renderAsStaff(OverviewPage, { props: NAV });
  const week = within(await screen.findByRole('region', { name: 'Неделя' }));
  expect(await week.findByRole('radio', { name: 'Визиты на сайт', description: '70 +100%' })).toBeTruthy();
  view.unmount();

  // An older API sends no days: no daily series, so no metric.
  stubApi({
    ...routes,
    'GET /api/admin/product': { body: twoWeeks },
    'GET /api/admin/metrics/acquisition': { body: site(undefined) }
  });
  renderAsStaff(OverviewPage, { props: NAV });
  const again = within(await screen.findByRole('region', { name: 'Неделя' }));
  await again.findByRole('radio', { name: 'Активные аккаунты' });
  expect(again.queryByRole('radio', { name: 'Визиты на сайт' })).toBeNull();
});

test('a reviewer is shown the open reports with a way to open them', async () => {
  stubApi({
    ...routes,
    'GET /api/admin/overview': {
      body: { ...overview, reports: { oldestAt: Date.now() - 5 * HOUR, reasons: ['spam', 'abuse'] } }
    }
  });
  const onOpenReports = vi.fn();
  renderAsStaff(OverviewPage, { props: { ...NAV, onOpenReports } });

  const attention = await screen.findByRole('region', { name: 'Требует внимания' });
  expect(within(attention).getByText('2 открытые жалобы')).toBeTruthy();
  expect(within(attention).getByText(/самая старая — 5 ч/)).toBeTruthy();
  await userEvent.click(within(attention).getByRole('button', { name: 'Разобрать' }));
  expect(onOpenReports).toHaveBeenCalledOnce();
});

const peer = (id: string, overrides: Partial<LiveRoomPeer> = {}): LiveRoomPeer => ({
  peerId: id,
  name: id,
  account: null,
  avatarColorKey: 'blue',
  joinedAt: Date.now() - HOUR,
  screen: false,
  client: 'browser',
  os: 'Windows',
  browser: 'Chrome',
  guestId: null,
  ipKey: null,
  location: null,
  network: 'good',
  ...overrides
});

const liveRoom = (
  roomId: string,
  name: string,
  peers: LiveRoomPeer[],
  overrides: Partial<LiveRoom> = {}
): LiveRoom => ({
  roomId,
  name,
  isStatic: true,
  avatarUrl: null,
  owner: null,
  since: Date.now() - HOUR,
  peers,
  ...overrides
});

const raid = liveRoom(
  'raid',
  'Рейд',
  [peer('Артём', { network: 'bad', cpuPressure: 'critical', relieved: true }), peer('Лиза', { network: 'unstable' })],
  { mediaRegion: 'spb' }
);
const lobby = liveRoom('calm', 'Лобби', [peer('Оля')], { mediaRegion: 'moscow' });

test('a voice worse than the norm, an overloaded client and bad answers each ask for attention', async () => {
  const onOpenTab = vi.fn();
  stubApi({
    ...routes,
    'GET /api/admin/overview': {
      body: {
        ...overview,
        openReports: 0,
        feedback: {
          day: { good: 7, bad: 2, tags: [{ tag: 'delay', count: 2 }] },
          week: { good: 41, bad: 9, tags: [{ tag: 'delay', count: 5 }] }
        }
      }
    },
    'GET /api/admin/rooms': { body: { ok: true, rooms: [raid, lobby] } }
  });
  renderAsStaff(OverviewPage, { props: { ...NAV, onOpenTab } });

  const attention = await screen.findByRole('region', { name: 'Требует внимания' });
  expect(await within(attention).findByText('Плохая связь у 2 человек')).toBeTruthy();
  expect(within(attention).getByText('Рейд — 2')).toBeTruthy();
  expect(within(attention).getByText('Перегружен процессор: 1 клиент')).toBeTruthy();
  expect(within(attention).getByText('Артём · облегчённый шумодав включён')).toBeTruthy();
  expect(within(attention).getByText('2 плохих отзыва из 9 за сутки')).toBeTruthy();
  expect(within(attention).getByText('задержка')).toBeTruthy();

  await userEvent.click(within(attention).getByRole('button', { name: 'Открыть звонки' }));
  expect(onOpenTab).toHaveBeenLastCalledWith('calls');
  await userEvent.click(within(attention).getByRole('button', { name: 'Все отзывы' }));
  expect(onOpenTab).toHaveBeenLastCalledWith('quality', 'feedback');
});

test('with nothing to look at the page says it is calm in one line, not in a block', async () => {
  stubApi({ ...routes, 'GET /api/admin/overview': { body: { ...overview, openReports: 0 } } });
  renderAsStaff(OverviewPage, { props: NAV });
  expect(await screen.findByText('Всё спокойно')).toBeTruthy();
  expect(screen.queryByRole('region', { name: 'Требует внимания' })).toBeNull();
});

test('someone who does not review reports is not shown them, nor the calls without the right to see rooms', async () => {
  const calls = stubApi(routes);
  // Every role reviews reports and sees rooms, so this one is given only the statistics.
  const pinia = createPinia();
  useStaffStore(pinia).staff = { ...staffOf('admin'), permissions: ['stats.view'] };
  renderWithApp(OverviewPage, { props: NAV }, pinia);
  await screen.findByText('сейчас онлайн');
  expect(screen.queryByText(/открытые? жалоб/)).toBeNull();
  expect(screen.queryByRole('region', { name: 'Сейчас в звонках' })).toBeNull();
  expect(screen.getByRole('region', { name: 'Сегодня' })).toBeTruthy();
  expect(calls.some((call) => call.url.pathname.startsWith('/api/admin/rooms'))).toBe(false);
});

test('the calls of now are rows that open the call, five of them, and the rest are behind «Все звонки»', async () => {
  const onOpenCall = vi.fn();
  const onOpenTab = vi.fn();
  stubApi({
    ...routes,
    'GET /api/admin/overview': {
      body: { ...overview, liveByRegion: [{ region: 'moscow', voiceRooms: 1, voicePeers: 3 }] }
    },
    'GET /api/admin/rooms': { body: { ok: true, rooms: [raid, lobby] } }
  });
  const view = renderAsStaff(OverviewPage, { props: { ...NAV, onOpenCall, onOpenTab } });

  const now = within(await screen.findByRole('region', { name: 'Сейчас в звонках' }));
  expect(await now.findByText('3 человека в 2 комнатах · Москва 3')).toBeTruthy();
  expect(now.getByText('Плохая у 1')).toBeTruthy();
  expect(now.getByText('Хорошая')).toBeTruthy();
  expect(now.getByText('Петербург')).toBeTruthy();
  expect(now.getByText('Москва')).toBeTruthy();
  expect(now.queryByRole('button', { name: 'Все звонки' })).toBeNull();
  // The row's name replaces its content for a screen reader, so it carries all of it.
  const row = now.getByRole('button', {
    name: /^Открыть звонок: Рейд, 2 человека, идёт 1 ч \d+ мин, сервер Петербург, связь: плохая у 1$/
  });
  expect(
    now.getByRole('button', { name: /^Открыть звонок: Лобби, 1 человек, .*сервер Москва, связь: хорошая$/ })
  ).toBeTruthy();
  await userEvent.click(row);
  expect(onOpenCall).toHaveBeenLastCalledWith({ kind: 'live', roomId: 'raid' });
  view.unmount();

  const many = Array.from({ length: 7 }, (_, index) => liveRoom(`r${index}`, `Комната ${index}`, [peer(`p${index}`)]));
  stubApi({ ...routes, 'GET /api/admin/rooms': { body: { ok: true, rooms: many } } });
  renderAsStaff(OverviewPage, { props: { ...NAV, onOpenTab } });
  const list = within(await screen.findByRole('region', { name: 'Сейчас в звонках' }));
  expect(await list.findAllByRole('button', { name: /Открыть звонок/ })).toHaveLength(5);
  expect(list.getByText('7 человек в 7 комнатах')).toBeTruthy();
  await userEvent.click(list.getByRole('button', { name: 'Все звонки' }));
  expect(onOpenTab).toHaveBeenLastCalledWith('calls');
});

test("a role without the right to see rooms still sees how many people are in calls, among today's figures", async () => {
  stubApi(routes);
  const pinia = createPinia();
  useStaffStore(pinia).staff = { ...staffOf('admin'), permissions: ['stats.view'] };
  renderWithApp(OverviewPage, { props: NAV }, pinia);
  await screen.findByText('сейчас онлайн');
  expect(figure('звонков').getByText('сейчас 3 человека в 1 комнате')).toBeTruthy();
});

test('with nobody in a call the section says so', async () => {
  stubApi(routes);
  renderAsStaff(OverviewPage, { props: NAV });
  const now = within(await screen.findByRole('region', { name: 'Сейчас в звонках' }));
  expect(await now.findByText('Сейчас никто не в звонке')).toBeTruthy();
});

test('a server without LiveKit or a measurement says so', async () => {
  stubApi({
    ...routes,
    'GET /api/admin/overview': { body: { ...overview, livekit: false, system: null } }
  });
  renderAsStaff(OverviewPage, { props: NAV });
  const server = await screen.findByRole('region', { name: 'Сервер' });
  expect(within(server).getByText('LiveKit выключен')).toBeTruthy();
  expect(within(server).getByText(/Замеров ещё нет/)).toBeTruthy();
});

test('the dashboard asks again every half minute while it is on screen, and stops when it leaves', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  try {
    const calls = stubApi(routes);
    const view = renderAsStaff(OverviewPage, { props: NAV });
    await screen.findByText('сейчас онлайн');
    const overviewCalls = () => calls.filter((call) => call.url.pathname === '/api/admin/overview').length;
    expect(overviewCalls()).toBe(1);

    vi.advanceTimersByTime(30_000);
    await waitFor(() => expect(overviewCalls()).toBe(2));

    view.unmount();
    vi.advanceTimersByTime(90_000);
    expect(overviewCalls()).toBe(2);
  } finally {
    vi.useRealTimers();
  }
});

test('a role the dashboard is not for is told so, and a failed load can be retried', async () => {
  stubApi({ ...routes, 'GET /api/admin/overview': denied });
  renderAsStaff(OverviewPage, { props: NAV });
  expect(await screen.findByText('Этот раздел недоступен вашей роли.')).toBeTruthy();
  cleanup();

  let fail = true;
  stubApi({
    ...routes,
    'GET /api/admin/overview': () =>
      fail ? { status: 500, body: { ok: false, error: 'boom', code: 'internal_error' } } : { body: overview }
  });
  renderAsStaff(OverviewPage, { props: NAV });
  const retry = await screen.findByRole('button', { name: 'Повторить' });
  fail = false;
  await userEvent.click(retry);
  expect(await screen.findByText('сейчас онлайн')).toBeTruthy();
});

test('the dashboard waits for a slow answer before asking again', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  try {
    let release: (reply: Reply) => void = () => {};
    const slow = new Promise<Reply>((resolve) => {
      release = resolve;
    });
    let asked = 0;
    const calls = stubApi({
      ...routes,
      'GET /api/admin/overview': () => {
        asked += 1;
        return asked === 1 ? slow : { body: overview };
      }
    });
    renderAsStaff(OverviewPage, { props: NAV });
    const overviewCalls = () => calls.filter((call) => call.url.pathname === '/api/admin/overview').length;
    await waitFor(() => expect(overviewCalls()).toBe(1));

    vi.advanceTimersByTime(90_000);
    expect(overviewCalls()).toBe(1);

    release({ body: overview });
    await slow;
    expect(await screen.findByText('сейчас онлайн')).toBeTruthy();
    vi.advanceTimersByTime(30_000);
    await waitFor(() => expect(overviewCalls()).toBe(2));
  } finally {
    vi.useRealTimers();
  }
});

test('the server block shows the media node compactly with only its measured process data', async () => {
  stubApi({
    ...routes,
    'GET /api/admin/overview': {
      body: {
        ...overview,
        systemNodes: [
          primaryNode(overview.system),
          { region: 'moscow', role: 'media', resourceScope: 'process', latest: mediaSample(Date.now()) }
        ]
      }
    }
  });
  const onOpenTab = vi.fn();
  renderAsStaff(OverviewPage, { props: { ...NAV, onOpenTab } });
  const server = within(await screen.findByRole('region', { name: 'Сервер' }));
  const primary = within(server.getByRole('region', { name: 'Петербург' }));
  const media = within(server.getByRole('region', { name: 'Москва' }));
  expect(primary.getByText('Ответ API 18 мс')).toBeTruthy();
  expect(primary.getByRole('progressbar', { name: 'Диск' })).toBeTruthy();
  expect(media.getByText('Процессор LiveKit')).toBeTruthy();
  expect(media.getByText('120 МБ')).toBeTruthy();
  expect(media.getByText('0,5%')).toBeTruthy();
  expect(media.queryByRole('progressbar', { name: 'Диск' })).toBeNull();
  expect(media.queryByText(/Ответ API/)).toBeNull();
  await userEvent.click(server.getByRole('button', { name: 'Подробнее' }));
  expect(onOpenTab).toHaveBeenLastCalledWith('system');
});
