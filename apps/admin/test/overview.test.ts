// The dashboard: the headline numbers with how they moved, the server at a
// glance, the link to the open reports for those who review them, a refresh
// every half minute, and the notice when a load fails.

import { cleanup, screen, waitFor, within } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { LiveRoom, LiveRoomPeer } from '@voiceroom/shared/contracts/admin';
import OverviewPage from '../src/pages/OverviewPage.vue';
import { createPinia } from 'pinia';
import { useStaffStore } from '../src/staff.store.ts';
import { staffOf, stubApi, type Reply } from './helpers/api.ts';
import { renderAsStaff, renderWithApp } from './helpers/render.ts';
import { stubChartBox } from './helpers/chart-box.ts';
import {
  DAY,
  HOUR,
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
  'GET /api/admin/system': { body: system }
};

test('the dashboard shows the numbers of now and of today, how they moved, and the server at a glance', async () => {
  const calls = stubApi({
    ...routes,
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
        },
        liveByRegion: [{ region: 'moscow', voiceRooms: 1, voicePeers: 3 }]
      }
    }
  });
  const onOpenTab = vi.fn();
  renderAsStaff(OverviewPage, { props: { ...NAV, onOpenTab } });

  const tile = async (group: string, label: string) => {
    const list = await screen.findByRole('list', { name: group });
    return within(must(within(list).getByText(label).closest<HTMLElement>('[role="listitem"]'), `the tile ${label}`));
  };
  expect((await tile('Сейчас', 'Онлайн')).getByText('5')).toBeTruthy();
  expect((await tile('Сейчас', 'Онлайн')).getByText('и 2 гостевых подключений')).toBeTruthy();
  expect((await tile('Сейчас', 'В звонках')).getByText(/3 человека · Москва 3/)).toBeTruthy();
  expect(await (await tile('Люди', 'Активны сегодня')).findByText('+1 к вчера')).toBeTruthy();
  expect((await tile('Люди', 'Новых сегодня')).getByText('1')).toBeTruthy();
  expect((await tile('Часы в войсе', 'Сегодня')).getByText('+0,6 ч к вчера')).toBeTruthy();
  expect((await tile('Часы в войсе', 'Вчера')).getByText('1 ч')).toBeTruthy();
  expect((await tile('Часы в войсе', 'За 7 дней')).getByText('8 ч')).toBeTruthy();
  expect((await tile('Звонки', 'Сегодня')).getByText('5')).toBeTruthy();
  expect((await tile('Звонки', 'За 7 дней')).getByText('31')).toBeTruthy();
  expect(screen.queryByRole('img', { name: 'Онлайн за сутки' })).toBeNull();
  expect(screen.queryByRole('region', { name: 'Последние звонки' })).toBeNull();
  await userEvent.click(screen.getByRole('button', { name: 'Вся история' }));
  expect(onOpenTab).toHaveBeenLastCalledWith('calls');
  await userEvent.click(screen.getByRole('button', { name: 'Подробнее в «Аудитории»' }));
  expect(onOpenTab).toHaveBeenLastCalledWith('audience');

  const server = screen.getByRole('region', { name: 'Сервер' });
  expect(within(server).getByText('LiveKit работает')).toBeTruthy();
  // 75 of 80 GB is past the warning line.
  const disk = within(server).getByLabelText('Диск');
  expect(disk.getAttribute('aria-valuetext')).toBe('93,8%');
  expect(disk.closest('.admin-overview-server__gauge')?.classList.contains('admin-tone--danger')).toBe(true);
  expect(within(server).getByText(/Версия 2\.9\.0 · работает 3 ч 0 мин/)).toBeTruthy();

  // Two weeks of days for comparisons, and one hour for API errors.
  const productCall = must(
    calls.find((call) => call.url.pathname === '/api/admin/product'),
    'the product request'
  );
  const from = Date.parse(must(productCall.url.searchParams.get('from'), 'from'));
  const to = Date.parse(must(productCall.url.searchParams.get('to'), 'to'));
  expect((to - from) / DAY).toBe(13);
  const systemCall = must(
    calls.find((call) => call.url.pathname === '/api/admin/system'),
    'the system request'
  );
  expect(Number(systemCall.url.searchParams.get('to')) - Number(systemCall.url.searchParams.get('from'))).toBe(HOUR);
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
  expect(within(attention).getByText('Открытые жалобы')).toBeTruthy();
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

const liveRoom = (roomId: string, name: string, peers: LiveRoomPeer[]): LiveRoom => ({
  roomId,
  name,
  isStatic: true,
  avatarUrl: null,
  owner: null,
  since: Date.now() - HOUR,
  peers
});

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
    'GET /api/admin/rooms': {
      body: {
        ok: true,
        rooms: [
          liveRoom('raid', 'Рейд', [
            peer('Артём', { network: 'bad', cpuPressure: 'critical', relieved: true }),
            peer('Лиза', { network: 'unstable' })
          ]),
          liveRoom('calm', 'Лобби', [peer('Оля')])
        ]
      }
    }
  });
  renderAsStaff(OverviewPage, { props: { ...NAV, onOpenTab } });

  const attention = await screen.findByRole('region', { name: 'Требует внимания' });
  expect(await within(attention).findByText('Рейд — 2')).toBeTruthy();
  expect(within(attention).getByText('Артём · облегчённый шумодав включён')).toBeTruthy();
  expect(within(attention).getByText('2 из 9')).toBeTruthy();

  await userEvent.click(within(attention).getByRole('button', { name: 'Открыть звонки' }));
  expect(onOpenTab).toHaveBeenLastCalledWith('calls');
  await userEvent.click(within(attention).getByRole('button', { name: 'Все отзывы' }));
  expect(onOpenTab).toHaveBeenLastCalledWith('quality', 'feedback');
  expect(screen.queryByRole('list', { name: 'Сейчас в звонках' })).toBeNull();
  expect(screen.queryByRole('region', { name: 'Отзывы за 7 дней' })).toBeNull();
});

test('with nothing to look at the attention section says it is calm', async () => {
  stubApi({ ...routes, 'GET /api/admin/overview': { body: { ...overview, openReports: 0 } } });
  renderAsStaff(OverviewPage, { props: NAV });
  const attention = await screen.findByRole('region', { name: 'Требует внимания' });
  expect(within(attention).getByText('Всё спокойно')).toBeTruthy();
});

test('someone who does not review reports is not shown them, and no reports hides the card', async () => {
  stubApi(routes);
  // Every role reviews reports, so this one is given only the statistics.
  const pinia = createPinia();
  useStaffStore(pinia).staff = { ...staffOf('admin'), permissions: ['stats.view'] };
  renderWithApp(OverviewPage, { props: NAV }, pinia);
  await screen.findByRole('list', { name: 'Сейчас' });
  expect(screen.queryByText('Открытые жалобы')).toBeNull();
  cleanup();

  stubApi({ ...routes, 'GET /api/admin/overview': { body: { ...overview, openReports: 0 } } });
  renderAsStaff(OverviewPage, { props: NAV });
  await screen.findByRole('list', { name: 'Сейчас' });
  expect(screen.queryByText('Открытые жалобы')).toBeNull();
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
    await screen.findByRole('list', { name: 'Сейчас' });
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
  expect(await screen.findByRole('list', { name: 'Сейчас' })).toBeTruthy();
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
    expect(await screen.findByRole('list', { name: 'Сейчас' })).toBeTruthy();
    vi.advanceTimersByTime(30_000);
    await waitFor(() => expect(overviewCalls()).toBe(2));
  } finally {
    vi.useRealTimers();
  }
});

test('the server card shows both regions and gives the media node only its measured process data', async () => {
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
  expect(primary.getByText('Задержка API')).toBeTruthy();
  expect(primary.getByText('18 мс')).toBeTruthy();
  expect(media.getByText('Процессор LiveKit')).toBeTruthy();
  expect(media.getByText('120 МБ')).toBeTruthy();
  expect(media.getByText('0,5%')).toBeTruthy();
  expect(media.queryByLabelText('Диск')).toBeNull();
  expect(media.queryByText('Задержка API')).toBeNull();
  await userEvent.click(server.getByRole('button', { name: 'Подробнее' }));
  expect(onOpenTab).toHaveBeenLastCalledWith('system');
});
