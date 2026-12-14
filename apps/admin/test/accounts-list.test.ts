// The accounts list: the filters carry the counts, the quiet line keeps what the old figures said,
// an API a release behind shows no invented numbers, and a failed load can be retried.

import { cleanup, screen, within } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test, vi } from 'vitest';
import type { AccountRow } from '@voiceroom/shared/contracts/admin';
import AccountsSection from '../src/pages/AccountsPage.vue';
import { stubApi } from './helpers/api.ts';
import { renderAsStaff } from './helpers/render.ts';

afterEach(cleanup);

const row = (overrides: Partial<AccountRow> = {}): AccountRow => ({
  id: 'u-alice',
  login: 'alice',
  displayName: 'Алиса',
  avatarUrl: null,
  avatarColorKey: 'blurple',
  avatarAccent: null,
  createdAt: Date.now() - 864e5,
  lastSeenAt: Date.now() - 864e5,
  activeDays: 4,
  clients: { desktopApp: false, browser: false, mobile: false },
  voiceMinutes: 0,
  messages: 0,
  ownedRooms: 0,
  reportsAgainst: 0,
  online: false,
  admin: false,
  badge: null,
  status: 'active',
  ...overrides
});

const props = { accountId: null, onOpenAccount: vi.fn(), onOpenCall: vi.fn(), onShowCalls: vi.fn() };

test('the filters show their counts and the quiet line keeps the weekly and processor facts', async () => {
  stubApi({
    'GET /api/admin/rooms': { body: { ok: true, rooms: [] } },
    'GET /api/admin/accounts': {
      body: {
        ok: true,
        accounts: [row()],
        total: 412,
        page: 1,
        pageSize: 50,
        counts: { all: 412, online: 24, new: 14, active: 118 },
        cpuOverloaded: 2
      }
    }
  });
  renderAsStaff(AccountsSection, { props });
  await screen.findByRole('button', { name: /Алиса/ });
  const group = screen.getByRole('radiogroup', { name: 'Показать' });
  expect(within(group).getByRole('radio', { name: 'Все' }).getAttribute('aria-checked')).toBe('true');
  expect(within(group).getByText('412')).toBeTruthy();
  expect(within(group).getByText('118')).toBeTruthy();
  expect(screen.getByText(/\+14 за неделю/)).toBeTruthy();
  expect(screen.getByText(/процессор перегружен у 2/)).toBeTruthy();
});

test('an older API without counts shows no figures and no quiet line', async () => {
  stubApi({
    'GET /api/admin/rooms': { body: { ok: true, rooms: [] } },
    'GET /api/admin/accounts': { body: { ok: true, accounts: [row()], total: 1, page: 1, pageSize: 50 } }
  });
  renderAsStaff(AccountsSection, { props });
  await screen.findByRole('button', { name: /Алиса/ });
  const group = screen.getByRole('radiogroup', { name: 'Показать' });
  expect(within(group).queryByText('0')).toBeNull();
  expect(screen.queryByText(/за неделю/)).toBeNull();
  // Nothing known is a dash, and reports are shown only when there are any.
  expect(screen.getAllByText('—').length).toBeGreaterThan(0);
});

test('an empty answer says nobody fits', async () => {
  stubApi({
    'GET /api/admin/rooms': { body: { ok: true, rooms: [] } },
    'GET /api/admin/accounts': { body: { ok: true, accounts: [], total: 0, page: 1, pageSize: 50 } }
  });
  renderAsStaff(AccountsSection, { props });
  expect(await screen.findByText('Под этот поиск никто не подходит')).toBeTruthy();
  expect(screen.getByText('Никого')).toBeTruthy();
});

test('a list that failed to load offers another try', async () => {
  let failing = true;
  stubApi({
    'GET /api/admin/rooms': { body: { ok: true, rooms: [] } },
    'GET /api/admin/accounts': () =>
      failing
        ? { status: 500, body: { ok: false, error: 'boom', code: 'internal_error' } }
        : { body: { ok: true, accounts: [row()], total: 1, page: 1, pageSize: 50 } }
  });
  renderAsStaff(AccountsSection, { props });
  const retry = await screen.findByRole('button', { name: /Повторить/ });
  failing = false;
  await userEvent.click(retry);
  expect(await screen.findByRole('button', { name: /Алиса/ })).toBeTruthy();
});

test('the panel closes with its button and keeps the sanctions apart from the primary action', async () => {
  stubApi({
    'GET /api/admin/rooms': { body: { ok: true, rooms: [] } },
    'GET /api/admin/rooms/calls': { body: { ok: true, calls: [], next: null, keepDays: 90 } },
    'GET /api/admin/accounts/u-alice': {
      body: {
        ok: true,
        account: row({ reportsAgainst: 2 }),
        block: null,
        deletion: null,
        days: [],
        ownedRooms: [],
        memberOf: 0,
        devices: [],
        reports: { against: 2, againstOpen: 1, filed: 0 },
        actions: []
      }
    },
    'GET /api/admin/accounts': {
      body: { ok: true, accounts: [row({ reportsAgainst: 2 })], total: 1, page: 1, pageSize: 50 }
    }
  });
  renderAsStaff(AccountsSection, { props });
  await userEvent.click(await screen.findByRole('button', { name: /Алиса/ }));
  const panel = await screen.findByRole('complementary', { name: 'Аккаунт: Алиса' });
  expect(await within(panel).findByRole('button', { name: 'Открыть карточку' })).toBeTruthy();
  expect(within(panel).getByRole('button', { name: 'Заблокировать' })).toBeTruthy();
  expect(within(panel).getByText('открытых: 1')).toBeTruthy();
  await userEvent.click(within(panel).getByRole('button', { name: 'Закрыть' }));
  expect(screen.queryByRole('complementary')).toBeNull();
});
