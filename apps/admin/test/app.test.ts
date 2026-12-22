// The admin app's frame: the menu opens the sections a role may see, in their
// groups, starts on the first of them when the address names another, and
// counts the open reports for those who review them; it folds and keeps that;
// the page header says where you are, how fresh the numbers are and asks again on
// a click; the search finds accounts and rooms and opens them.

import { screen, waitFor, within } from '@testing-library/vue';
import { renderWithApp } from './helpers/render.ts';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { AccountDetail, AccountRow, LiveRoom } from '@voiceroom/shared/contracts/admin';
import type { AdminReport } from '@voiceroom/shared/contracts/reports';
import type { StaffRole } from '@voiceroom/shared/contracts/staff';
import App from '../src/App.vue';
import { stubChartBox } from './helpers/chart-box.ts';
import { staffOf, stubApi, type Route } from './helpers/api.ts';

let restoreChartBox = () => {};
beforeEach(() => {
  window.history.replaceState(null, '', '/');
  window.localStorage.clear();
  restoreChartBox = stubChartBox();
});
afterEach(() => {
  restoreChartBox();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function report(id: string): AdminReport {
  return {
    id,
    reason: 'spam',
    comment: '',
    createdAt: 1,
    reporter: { userId: 'u-1', login: 'one', displayName: 'Один' },
    target: {
      kind: 'direct_message',
      messageId: `m-${id}`,
      roomId: null,
      roomName: null,
      authorUserId: 'u-2',
      authorName: 'Два',
      text: 'текст',
      sentAt: 1,
      deleted: false
    }
  };
}

function alice(): AccountRow {
  return {
    id: 'u-alice',
    login: 'alice',
    displayName: 'Алиса',
    avatarUrl: null,
    avatarColorKey: 'blurple',
    avatarAccent: null,
    createdAt: Date.now() - 86_400_000,
    lastSeenAt: Date.now(),
    activeDays: 1,
    clients: { desktopApp: false, browser: true, mobile: false },
    voiceMinutes: 0,
    messages: 0,
    ownedRooms: 0,
    reportsAgainst: 0,
    online: true,
    admin: false,
    badge: null,
    status: 'active'
  };
}

const kitchen: LiveRoom = {
  roomId: 'kitchen',
  name: 'Кухня',
  isStatic: true,
  avatarUrl: null,
  owner: null,
  since: null,
  peers: []
};

function signedInAs(role: StaffRole, openReports = 0, more: Record<string, Route> = {}) {
  return stubApi({
    'GET /api/staff/me': { body: { ok: true, ...staffOf(role) } },
    'GET /api/admin/user-reports': { body: { ok: true, reports: [] } },
    'GET /api/admin/reports': {
      body: { ok: true, reports: Array.from({ length: openReports }, (_, index) => report(`r-${String(index)}`)) }
    },
    ...more
  });
}

async function menu(): Promise<HTMLElement> {
  return screen.findByRole('navigation', { name: 'Разделы' });
}

async function sections(): Promise<string[]> {
  return within(await menu())
    .getAllByRole('link')
    .map((link) => (link.textContent ?? '').replace(/\d+$/, ''));
}

test('a moderator sees accounts, rooms and reports, and no numbers or staff', async () => {
  signedInAs('moderator');
  renderWithApp(App);
  expect(await sections()).toEqual(['Пользователи', 'Звонки', 'Комнаты', 'Виджеты', 'Жалобы']);
  // A group with nothing the role may open is not shown at all.
  expect(within(await menu()).queryByText('Аналитика')).toBeNull();
  // "/" is the overview, which a moderator may not open: the first allowed section opens instead.
  await waitFor(() => expect(window.location.pathname).toBe('/accounts'));
  expect(screen.getByText('@staff · модератор')).toBeTruthy();
});

test('a superadmin sees every section in the menu order, the staff one included', async () => {
  signedInAs('superadmin');
  renderWithApp(App);
  expect(await sections()).toEqual([
    'Обзор',
    'Привлечение',
    'Аудитория',
    'Качество',
    'Сервер',
    'Пользователи',
    'Звонки',
    'Комнаты',
    'Виджеты',
    'Поддержка',
    'Жалобы',
    'Сотрудники'
  ]);
  for (const group of ['Аналитика', 'Модерация', 'Команда']) {
    expect(within(await menu()).getByText(group)).toBeTruthy();
  }
});

test('the address keeps the section across a reload, and the top bar names it', async () => {
  window.history.replaceState(null, '', '/staff');
  signedInAs('superadmin');
  renderWithApp(App);
  const staffLink = within(await menu()).getByRole('link', { name: 'Сотрудники' });
  expect(staffLink.getAttribute('aria-current')).toBe('page');
  expect(staffLink.getAttribute('href')).toBe('/staff');
  expect(screen.getByRole('heading', { level: 1, name: 'Сотрудники' })).toBeTruthy();
  expect(window.location.pathname).toBe('/staff');
});

test('a menu item opens its section', async () => {
  window.history.replaceState(null, '', '/accounts');
  signedInAs('moderator');
  renderWithApp(App);
  await userEvent.click(within(await menu()).getByRole('link', { name: 'Жалобы' }));
  expect(window.location.pathname).toBe('/reports');
  expect(screen.getByRole('heading', { level: 1, name: 'Жалобы' })).toBeTruthy();
});

test('the reports item counts the open reports', async () => {
  signedInAs('moderator', 3);
  renderWithApp(App);
  expect(await screen.findByLabelText('открытых: 3')).toBeTruthy();
});

test('the reports item discovers user reports even before opening the review page', async () => {
  signedInAs('moderator', 1, {
    'GET /api/admin/user-reports': {
      body: {
        ok: true,
        reports: [
          {
            id: 'user-r1',
            reason: 'abuse',
            comment: '',
            createdAt: 1,
            reporter: { userId: 'alice', login: 'alice', displayName: 'Alice' },
            target: { userId: 'bob', login: 'bob', displayName: 'Bob', deleted: false }
          }
        ]
      }
    }
  });
  renderWithApp(App);
  expect(await screen.findByLabelText('открытых: 2')).toBeTruthy();
});

test('the reports item keeps the fresh poll count while the reports page stays open', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  window.history.replaceState(null, '', '/reports');
  let asked = 0;
  stubApi({
    'GET /api/staff/me': { body: { ok: true, ...staffOf('moderator') } },
    'GET /api/admin/user-reports': { body: { ok: true, reports: [] } },
    // The poll and the page ask once each on opening; the poll a minute later hears of two more.
    'GET /api/admin/reports': () => {
      asked += 1;
      const count = asked <= 2 ? 1 : 3;
      return {
        body: { ok: true, reports: Array.from({ length: count }, (_, index) => report(`r-${String(index)}`)) }
      };
    }
  });
  renderWithApp(App);
  expect(await screen.findByLabelText('открытых: 1')).toBeTruthy();

  await vi.advanceTimersByTimeAsync(60_000);
  expect(await screen.findByLabelText('открытых: 3')).toBeTruthy();
  // The page has no new list, so it does not speak again over the fresh count.
  await vi.advanceTimersByTimeAsync(100);
  expect(screen.getByLabelText('открытых: 3')).toBeTruthy();
});

test('reviewing a user report subtracts it from the menu count with message reports still open', async () => {
  window.history.replaceState(null, '', '/reports');
  signedInAs('moderator', 1, {
    'GET /api/admin/user-reports': {
      body: {
        ok: true,
        reports: [
          {
            id: 'user-r1',
            reason: 'abuse',
            comment: '',
            createdAt: 1,
            reporter: { userId: 'alice', login: 'alice', displayName: 'Alice' },
            target: { userId: 'bob', login: 'bob', displayName: 'Bob', deleted: false }
          }
        ]
      }
    },
    'POST /api/admin/user-reports/user-r1/resolve': { body: { ok: true, resolved: 1 } }
  });
  renderWithApp(App);
  expect(await screen.findByLabelText('открытых: 2')).toBeTruthy();
  await userEvent.click(await screen.findByRole('button', { name: 'Рассмотрено' }));
  expect(await screen.findByLabelText('открытых: 1')).toBeTruthy();
});

test('the menu folds to a rail and stays folded after a reload', async () => {
  signedInAs('moderator');
  const first = renderWithApp(App);
  await userEvent.click(await screen.findByRole('button', { name: 'Свернуть боковую панель' }));
  expect(screen.queryByRole('navigation', { name: 'Разделы' })).toBeNull();
  // The rail still opens every section.
  const rail = screen.getByRole('navigation', { name: 'Разделы, кратко' });
  expect(within(rail).getByRole('link', { name: 'Комнаты' })).toBeTruthy();
  first.unmount();

  const second = renderWithApp(App);
  await userEvent.click(await screen.findByRole('button', { name: 'Развернуть боковую панель' }));
  second.unmount();
  renderWithApp(App);
  expect(await screen.findByRole('button', { name: 'Свернуть боковую панель' })).toBeTruthy();
});

test('a narrow window starts with the menu folded', async () => {
  const width = window.innerWidth;
  window.innerWidth = 800;
  try {
    signedInAs('moderator');
    renderWithApp(App);
    expect(await screen.findByRole('button', { name: 'Развернуть боковую панель' })).toBeTruthy();
  } finally {
    window.innerWidth = width;
  }
});

test('the folded menu opens over the content under the mouse, and Escape closes it', async () => {
  window.localStorage.setItem('vr-admin-sidebar-collapsed', 'true');
  signedInAs('moderator', 2);
  renderWithApp(App);
  const rail = await screen.findByRole('navigation', { name: 'Разделы, кратко' });
  expect(await within(rail).findByRole('link', { name: 'Жалобы, открытых: 2' })).toBeTruthy();
  expect(screen.queryByRole('navigation', { name: 'Разделы' })).toBeNull();

  await userEvent.hover(rail);
  expect(await screen.findByRole('navigation', { name: 'Разделы' })).toBeTruthy();
  await userEvent.keyboard('{Escape}');
  await waitFor(() => expect(screen.queryByRole('navigation', { name: 'Разделы' })).toBeNull());

  await userEvent.hover(rail);
  await userEvent.click(within(await menu()).getByRole('link', { name: 'Комнаты' }));
  await waitFor(() => expect(window.location.pathname).toBe('/rooms'));
  expect(screen.queryByRole('navigation', { name: 'Разделы' })).toBeNull();
  expect(window.localStorage.getItem('vr-admin-sidebar-collapsed')).toBe('true');
});

test('the menu edge is resized from the keyboard and folds with Home', async () => {
  signedInAs('moderator');
  renderWithApp(App);
  const edge = await screen.findByRole('separator', { name: 'Ширина боковой панели' });
  expect(edge.getAttribute('aria-valuenow')).toBe('280');
  edge.focus();
  await userEvent.keyboard('{ArrowRight}{ArrowRight}');
  expect(edge.getAttribute('aria-valuenow')).toBe('312');
  await userEvent.keyboard('{ArrowLeft}');
  expect(edge.getAttribute('aria-valuenow')).toBe('296');
  expect(window.localStorage.getItem('vr-admin-sidebar-width')).toBe('296');
  // Never narrower than the menu's least width.
  for (let step = 0; step < 10; step += 1) await userEvent.keyboard('{ArrowLeft}');
  expect(edge.getAttribute('aria-valuenow')).toBe('240');

  await userEvent.keyboard('{Home}');
  expect(await screen.findByRole('button', { name: 'Развернуть боковую панель' })).toBeTruthy();
  expect(screen.queryByRole('separator', { name: 'Ширина боковой панели' })).toBeNull();
  expect(window.localStorage.getItem('vr-admin-sidebar-collapsed')).toBe('true');
});

test('the width saved before comes back, and the profile names the login and role', async () => {
  window.localStorage.setItem('vr-admin-sidebar-width', '360');
  signedInAs('admin');
  renderWithApp(App);
  const edge = await screen.findByRole('separator', { name: 'Ширина боковой панели' });
  expect(edge.getAttribute('aria-valuenow')).toBe('360');
  expect(screen.getByText('@staff · админ')).toBeTruthy();
  expect(screen.getByRole('link', { name: 'Открыть VoiceRoom' }).getAttribute('href')).toBe('https://site.test');
});

test('the widgets section is in the menu only for those who may see the rooms', async () => {
  stubApi({
    'GET /api/staff/me': {
      body: { ok: true, ...staffOf('moderator'), permissions: ['reports.review', 'accounts.view'] }
    },
    'GET /api/admin/user-reports': { body: { ok: true, reports: [] } },
    'GET /api/admin/reports': { body: { ok: true, reports: [] } }
  });
  renderWithApp(App);
  expect(await sections()).toEqual(['Пользователи', 'Жалобы']);
});

test("an account's card puts the account's name in the page header under the accounts", async () => {
  window.history.replaceState(null, '', '/accounts/u-alice');
  const detail: AccountDetail = {
    ok: true,
    account: alice(),
    block: null,
    deletion: null,
    days: [],
    ownedRooms: [],
    memberOf: 0,
    devices: [],
    reports: { against: 0, againstOpen: 0, filed: 0 },
    actions: []
  };
  signedInAs('moderator', 0, { 'GET /api/admin/accounts/u-alice': { body: detail } });
  renderWithApp(App);
  const title = await screen.findByRole('heading', { level: 1, name: 'Алиса' });
  const header = title.closest('header');
  if (!header) throw new Error('The page header is missing');
  expect(within(header).getByText('Пользователи')).toBeTruthy();
});

test('the page header says how fresh the rooms are and asks again on a click', async () => {
  window.history.replaceState(null, '', '/rooms');
  let asked = 0;
  signedInAs('moderator', 0, {
    'GET /api/admin/rooms': () => {
      asked += 1;
      return { body: { ok: true, rooms: [] } };
    },
    'GET /api/admin/rooms/calls': { body: { ok: true, calls: [], next: null, keepDays: 90 } }
  });
  renderWithApp(App);
  expect(await screen.findByText(/Обновлено/)).toBeTruthy();
  expect(screen.getByText('· каждые 5 с')).toBeTruthy();
  const before = asked;
  await userEvent.click(screen.getByRole('button', { name: 'Обновить' }));
  await waitFor(() => expect(asked).toBe(before + 1));
});

test('a section that does not refresh by itself shows no refresh status', async () => {
  window.history.replaceState(null, '', '/staff');
  signedInAs('superadmin');
  renderWithApp(App);
  await menu();
  expect(screen.queryByRole('button', { name: 'Обновить' })).toBeNull();
});

test('the search finds accounts and rooms in voice, and Enter opens the first', async () => {
  window.history.replaceState(null, '', '/rooms');
  const calls = signedInAs('moderator', 0, {
    'GET /api/admin/accounts': {
      body: { ok: true, accounts: [alice()], total: 1, page: 1, pageSize: 50 }
    },
    'GET /api/admin/accounts/u-alice': { status: 404, body: { ok: false, error: 'нет', code: 'not_found' } },
    'GET /api/admin/rooms': { body: { ok: true, rooms: [kitchen] } },
    'GET /api/admin/rooms/calls': { body: { ok: true, calls: [], next: null, keepDays: 90 } }
  });
  renderWithApp(App);
  const search = await screen.findByRole('combobox', { name: 'Поиск по аккаунтам и комнатам' });

  await userEvent.type(search, 'кух');
  const found = await screen.findByRole('listbox', { name: 'Найдено' });
  expect(await within(found).findByRole('option', { name: /Кухня/ })).toBeTruthy();
  expect(
    calls.some((call) => call.url.pathname === '/api/admin/accounts' && call.url.searchParams.get('q') === 'кух')
  ).toBe(true);

  await userEvent.clear(search);
  await userEvent.type(search, 'ali');
  await waitFor(() =>
    expect(within(screen.getByRole('listbox', { name: 'Найдено' })).getByRole('option', { name: /Алиса/ })).toBeTruthy()
  );
  await userEvent.keyboard('{Enter}');
  expect(window.location.pathname).toBe('/accounts/u-alice');
});

test('a room found by the search opens the calls section with its call history', async () => {
  window.history.replaceState(null, '', '/accounts');
  const calls = signedInAs('moderator', 0, {
    'GET /api/admin/accounts': { body: { ok: true, accounts: [], total: 0, page: 1, pageSize: 50 } },
    'GET /api/admin/rooms': { body: { ok: true, rooms: [kitchen] } },
    'GET /api/admin/rooms/calls': { body: { ok: true, calls: [], next: null, keepDays: 90 } }
  });
  renderWithApp(App);
  await userEvent.type(await screen.findByRole('combobox', { name: 'Поиск по аккаунтам и комнатам' }), 'kitchen');
  await userEvent.click(await screen.findByRole('option', { name: /Кухня/ }));
  expect(window.location.pathname).toBe('/calls/history/kitchen');
  expect(await screen.findByRole('button', { name: /Показать все комнаты/ })).toBeTruthy();
  const asked = calls.filter((call) => call.url.pathname === '/api/admin/rooms/calls');
  expect(asked.at(-1)?.url.searchParams.get('roomId')).toBe('kitchen');
});

test('nothing found is said so', async () => {
  signedInAs('moderator', 0, {
    'GET /api/admin/accounts': { body: { ok: true, accounts: [], total: 0, page: 1, pageSize: 50 } },
    'GET /api/admin/rooms': { body: { ok: true, rooms: [] } }
  });
  renderWithApp(App);
  await userEvent.type(await screen.findByRole('combobox', { name: 'Поиск по аккаунтам и комнатам' }), 'zzz');
  expect(await screen.findByText('Ничего не найдено')).toBeTruthy();
});

test('search highlights the first result and navigates across result groups with arrows', async () => {
  window.history.replaceState(null, '', '/staff');
  signedInAs('superadmin', 0, {
    'GET /api/admin/accounts': {
      body: { ok: true, accounts: [alice()], total: 1, page: 1, pageSize: 50 }
    },
    'GET /api/admin/rooms': { body: { ok: true, rooms: [kitchen] } },
    'GET /api/admin/rooms/calls': { body: { ok: true, calls: [], next: null, keepDays: 90 } }
  });
  renderWithApp(App);
  const user = userEvent.setup();
  const search = await screen.findByRole('combobox', { name: 'Поиск по аккаунтам и комнатам' });
  await user.type(search, 'kitchen');
  const results = await screen.findByRole('listbox', { name: 'Найдено' });
  const account = await within(results).findByRole('option', { name: /Алиса/ });
  const room = within(results).getByRole('option', { name: /Кухня/ });
  expect(search.getAttribute('aria-activedescendant')).toBe(account.id);
  await user.keyboard('{ArrowDown}');
  expect(search.getAttribute('aria-activedescendant')).toBe(room.id);
  await user.keyboard('{Enter}');
  expect(window.location.pathname).toBe('/calls/history/kitchen');
});

test('Ctrl+K puts the cursor in the search', async () => {
  signedInAs('moderator');
  renderWithApp(App);
  const search = await screen.findByRole('combobox', { name: 'Поиск по аккаунтам и комнатам' });
  await userEvent.keyboard('{Control>}k{/Control}');
  expect(document.activeElement).toBe(search);
});

test('a legacy history link opens the filtered calls section at its new address', async () => {
  window.history.replaceState(null, '', '/rooms?roomId=kitchen');
  const calls = signedInAs('moderator', 0, {
    'GET /api/admin/rooms': { body: { ok: true, rooms: [] } },
    'GET /api/admin/rooms/calls': { body: { ok: true, calls: [], next: null, keepDays: 90 } }
  });
  renderWithApp(App);
  const link = within(await menu()).getByRole('link', { name: 'Звонки' });
  expect(link.getAttribute('href')).toBe('/calls');
  expect(link.getAttribute('aria-current')).toBe('page');
  expect(window.location.pathname).toBe('/calls/history/kitchen');
  expect(window.location.search).toBe('');
  const clear = await screen.findByRole('button', { name: 'kitchen Показать все комнаты' });
  expect(calls.find(({ url }) => url.pathname === '/api/admin/rooms/calls')?.url.searchParams.get('roomId')).toBe(
    'kitchen'
  );
  await userEvent.click(clear);
  expect(window.location.pathname).toBe('/calls');
});

test('the rooms section shows only persistent rooms and its history link opens calls', async () => {
  window.history.replaceState(null, '', '/rooms');
  const calls = signedInAs('moderator', 0, {
    'GET /api/admin/rooms': { body: { ok: true, rooms: [kitchen] } },
    'GET /api/admin/rooms/static': {
      body: {
        ok: true,
        total: 1,
        page: 1,
        pageSize: 50,
        counts: { all: 1, active: 1, trouble: 0, quiet: 0 },
        rooms: [
          {
            id: 'kitchen',
            name: 'Кухня',
            avatarUrl: null,
            owner: null,
            members: 2,
            createdAt: Date.now(),
            calls30d: 1,
            voiceMinutes30d: 30,
            lastCallAt: null,
            live: true,
            quality30d: null
          }
        ]
      }
    },
    'GET /api/admin/rooms/calls': { body: { ok: true, calls: [], next: null, keepDays: 90 } }
  });
  renderWithApp(App);
  const rooms = await screen.findByRole('table', { name: 'Постоянные комнаты' });
  expect(within(rooms).getByText('Кухня')).toBeTruthy();
  const stats = screen.getByRole('list', { name: 'Главное о комнатах' });
  expect(within(stats).getByText('Сейчас в звонке').closest('[role="listitem"]')?.textContent).toContain('1');
  expect(screen.queryByRole('region', { name: 'Сейчас в звонках' })).toBeNull();
  expect(calls.some(({ url }) => url.pathname === '/api/admin/rooms/calls')).toBe(false);
  await userEvent.click(within(rooms).getByRole('button', { name: /История звонков/ }));
  expect(await screen.findByRole('region', { name: 'История звонков' })).toBeTruthy();
  expect(window.location.pathname).toBe('/calls/history/kitchen');
});

const acquisitionRoutes: Record<string, Route> = {
  'GET /api/admin/metrics/acquisition': { body: { ok: true, available: false } },
  'GET /api/admin/metrics/desktop': {
    body: {
      ok: true,
      from: '2026-12-01',
      to: '2026-12-14',
      siteDownloadClicks: null,
      assetDownloads: null,
      lifecycle: null
    }
  }
};

test('a section made of pages shows them as tabs: each is a link with an address of its own and back returns', async () => {
  window.history.replaceState(null, '', '/acquisition');
  signedInAs('admin', 0, acquisitionRoutes);
  renderWithApp(App);
  const tabs = await screen.findByRole('tablist', { name: 'Привлечение' });
  const site = within(tabs).getByRole('tab', { name: 'Сайт' });
  const desktop = within(tabs).getByRole('tab', { name: 'Desktop' });
  expect(site.getAttribute('aria-selected')).toBe('true');
  expect(site.getAttribute('href')).toBe('/acquisition');
  expect(desktop.getAttribute('href')).toBe('/acquisition/desktop');
  expect(within(tabs).getByRole('tab', { name: 'Создание комнат' }).getAttribute('href')).toBe(
    '/acquisition/room-creation'
  );
  expect(within(tabs).getByRole('tab', { name: 'Воронка' }).getAttribute('href')).toBe('/acquisition/funnel');
  // The menu entry stays current on every page of its section.
  expect(
    within(await menu())
      .getByRole('link', { name: 'Привлечение' })
      .getAttribute('aria-current')
  ).toBe('page');

  await userEvent.click(desktop);
  expect(window.location.pathname).toBe('/acquisition/desktop');
  expect(await screen.findByText('Приложение ещё не прислало данных за этот период')).toBeTruthy();
  expect(desktop.getAttribute('aria-selected')).toBe('true');
  expect(
    within(await menu())
      .getByRole('link', { name: 'Привлечение' })
      .getAttribute('aria-current')
  ).toBe('page');

  window.history.back();
  await waitFor(() => expect(window.location.pathname).toBe('/acquisition'));
  await waitFor(() => expect(site.getAttribute('aria-selected')).toBe('true'));
});

test('the old addresses open their new pages in place of themselves', async () => {
  for (const [old, now] of [
    ['/product', '/audience'],
    ['/people', '/audience/people'],
    ['/feedback', '/quality/feedback']
  ] as const) {
    window.history.replaceState(null, '', old);
    const before = window.history.length;
    signedInAs('admin', 0, {
      'GET /api/admin/people': { body: { ok: true, items: [], total: 0, from: '2026-11-01', to: '2026-11-30' } }
    });
    const view = renderWithApp(App);
    await menu();
    expect(window.location.pathname).toBe(now);
    // Replaced, not pushed: back does not lead to the old address.
    expect(window.history.length).toBe(before);
    view.unmount();
  }
});

test('the period chosen on a page stays while moving between the pages of its section', async () => {
  window.history.replaceState(null, '', '/acquisition');
  signedInAs('admin', 0, acquisitionRoutes);
  renderWithApp(App);
  await userEvent.click(await screen.findByRole('button', { name: '30 дней' }));
  await userEvent.click(
    within(await screen.findByRole('group', { name: 'Готовые периоды' })).getByRole('button', { name: '7 дней' })
  );
  expect(await screen.findByRole('button', { name: '7 дней' })).toBeTruthy();
  await userEvent.click(screen.getByRole('tab', { name: 'Desktop' }));
  expect(await screen.findByText('Приложение ещё не прислало данных за этот период')).toBeTruthy();
  expect(screen.getByRole('button', { name: '7 дней' })).toBeTruthy();
  // Another section starts over on its own.
  await userEvent.click(within(await menu()).getByRole('link', { name: 'Качество' }));
  expect(await screen.findByRole('button', { name: '30 дней' })).toBeTruthy();
});

test('a role that may not open a section is taken to the first it may open', async () => {
  window.history.replaceState(null, '', '/audience/people');
  signedInAs('moderator');
  renderWithApp(App);
  await menu();
  await waitFor(() => expect(window.location.pathname).toBe('/accounts'));
});

test('Ctrl+K opens a folded menu and puts the cursor in the search', async () => {
  window.localStorage.setItem('vr-admin-sidebar-collapsed', 'true');
  signedInAs('moderator');
  renderWithApp(App);
  await screen.findByRole('button', { name: 'Развернуть боковую панель' });
  expect(screen.queryByRole('combobox', { name: 'Поиск по аккаунтам и комнатам' })).toBeNull();
  await userEvent.keyboard('{Control>}k{/Control}');
  const search = await screen.findByRole('combobox', { name: 'Поиск по аккаунтам и комнатам' });
  await waitFor(() => expect(document.activeElement).toBe(search));
});
