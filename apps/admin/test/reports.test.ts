// The reports section: a queue of open reports by message (two reports of one
// message are one block), each with the message as it stands now and its own
// actions, one decision closing every report of that message, the panel's count
// of open reports following what is shown, and the list asked again every minute.

import { cleanup, screen, waitFor, within } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test, vi } from 'vitest';
import type { AdminReport } from '@voiceroom/shared/contracts/reports';
import ReportsPage from '../src/pages/ReportsPage.vue';
import { stubApi as stubRoutes } from './helpers/api.ts';
import { renderAsStaff } from './helpers/render.ts';

const stubApi = (routes: Parameters<typeof stubRoutes>[0]) =>
  stubRoutes({
    'GET /api/admin/user-reports': { body: { ok: true, reports: [] } },
    ...routes
  });

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function adminReport(
  id: string,
  messageId: string,
  overrides: Partial<AdminReport['target']> = {},
  createdAt = Date.UTC(2026, 9, 13, 10)
): AdminReport {
  return {
    id,
    reason: 'abuse',
    comment: 'грубит',
    createdAt,
    reporter: { userId: 'u-alice', login: 'alice', displayName: 'Алиса' },
    target: {
      kind: 'room_message',
      messageId,
      roomId: 'kitchen',
      roomName: 'Кухня',
      authorUserId: 'u-bob',
      authorName: 'Боб',
      text: `текст ${messageId}`,
      sentAt: Date.UTC(2026, 9, 13, 9),
      deleted: false,
      ...overrides
    }
  };
}

const blocks = () => within(screen.getByRole('list', { name: 'Открытые жалобы' })).getAllByRole('article');
const block = (text: string) => {
  const found = blocks().find((item) => within(item).queryByText(text));
  if (!found) throw new Error(`no report block with ${text}`);
  return found;
};

test('two reports of one message are one block, and removing it drops both', async () => {
  const calls = stubApi({
    'GET /api/admin/reports': {
      body: {
        ok: true,
        reports: [
          adminReport('r1', 'm1', {}, Date.UTC(2026, 9, 13, 12)),
          adminReport('r2', 'm1'),
          adminReport('r3', 'm2', {}, Date.UTC(2026, 9, 13, 11))
        ]
      }
    },
    'POST /api/admin/reports/r1/resolve': { body: { ok: true, resolved: 2 } }
  });
  const onResolved = vi.fn();
  renderAsStaff(ReportsPage, { props: { onResolved, onOpenAccount: vi.fn() } }, 'moderator');

  await screen.findByRole('list', { name: 'Открытые жалобы' });
  // The newest report first; m1 was reported twice.
  const [m1, m2, ...rest] = blocks();
  if (!m1 || !m2 || rest.length) throw new Error('two blocks expected');
  expect(within(m1).getByText('текст m1')).toBeTruthy();
  expect(within(m1).getByText('2 жалобы на это сообщение')).toBeTruthy();
  expect(within(m2).getByText('текст m2')).toBeTruthy();
  await waitFor(() => expect(onResolved).toHaveBeenLastCalledWith(3));

  // Its place and its comments stand in the block.
  expect(within(m1).getByText(/Комната «Кухня»/)).toBeTruthy();
  expect(within(m1).getAllByText('грубит')).toHaveLength(2);

  await userEvent.click(within(m1).getByRole('button', { name: 'Удалить сообщение' }));
  await waitFor(() => expect(screen.queryByText('текст m1')).toBeNull());
  expect(calls.find((call) => call.method === 'POST')?.body).toEqual({ action: 'remove_message' });
  // The next message is left; the panel's count follows: one report is left open.
  expect(within(block('текст m2')).getByText('текст m2')).toBeTruthy();
  await waitFor(() => expect(onResolved).toHaveBeenLastCalledWith(1));
});

test('each block opens its own author, and dismisses its own report', async () => {
  const calls = stubApi({
    'GET /api/admin/reports': {
      body: { ok: true, reports: [adminReport('r1', 'm1'), adminReport('r2', 'm2', { authorUserId: 'u-carol' })] }
    },
    'POST /api/admin/reports/r2/resolve': { body: { ok: true, resolved: 1 } }
  });
  const onOpenAccount = vi.fn();
  renderAsStaff(ReportsPage, { props: { onResolved: vi.fn(), onOpenAccount } }, 'moderator');
  await screen.findByRole('list', { name: 'Открытые жалобы' });

  const second = block('текст m2');
  await userEvent.click(within(second).getByRole('button', { name: 'Аккаунт автора' }));
  expect(onOpenAccount).toHaveBeenCalledWith('u-carol');
  await userEvent.click(within(second).getByRole('button', { name: 'Отклонить' }));
  await waitFor(() => expect(screen.queryByText('текст m2')).toBeNull());
  expect(calls.find((call) => call.method === 'POST')?.body).toEqual({ action: 'dismiss' });
  expect(screen.getByText('текст m1')).toBeTruthy();
});

test('user reports share the open count and account navigation with message reports', async () => {
  stubApi({
    'GET /api/admin/reports': { body: { ok: true, reports: [adminReport('r1', 'm1')] } },
    'GET /api/admin/user-reports': {
      body: {
        ok: true,
        reports: [
          {
            id: 'u1',
            reason: 'spam',
            comment: '',
            createdAt: Date.UTC(2026, 9, 14),
            reporter: { userId: 'u-alice', login: 'alice', displayName: 'Алиса' },
            target: { userId: 'u-carol', login: 'carol', displayName: 'Каролина', deleted: false }
          }
        ]
      }
    },
    'POST /api/admin/user-reports/u1/resolve': { body: { ok: true, resolved: 1 } }
  });
  const onResolved = vi.fn();
  const onOpenAccount = vi.fn();
  renderAsStaff(ReportsPage, { props: { onResolved, onOpenAccount } }, 'moderator');

  const users = await screen.findByRole('region', { name: 'Жалобы на пользователей' });
  await waitFor(() => expect(onResolved).toHaveBeenLastCalledWith(2));
  await userEvent.click(within(users).getByRole('button', { name: 'Открыть аккаунт' }));
  expect(onOpenAccount).toHaveBeenCalledWith('u-carol');
  await userEvent.click(within(users).getByRole('button', { name: 'Рассмотрено' }));
  expect(await within(users).findByText('Жалоб на пользователей нет')).toBeTruthy();
  expect(block('текст m1')).toBeTruthy();
  await waitFor(() => expect(onResolved).toHaveBeenLastCalledWith(1));
});

test('a message that is already gone can be dismissed but not removed again', async () => {
  const calls = stubApi({
    'GET /api/admin/reports': { body: { ok: true, reports: [adminReport('r1', 'm1', { deleted: true })] } },
    'POST /api/admin/reports/r1/resolve': { body: { ok: true, resolved: 1 } }
  });
  renderAsStaff(ReportsPage, { props: { onResolved: vi.fn(), onOpenAccount: vi.fn() } }, 'moderator');

  expect(await screen.findByText(/уже удалено/)).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Удалить сообщение' }).hasAttribute('disabled')).toBe(true);
  await userEvent.click(screen.getByRole('button', { name: 'Отклонить' }));

  expect(await screen.findByText('Открытых жалоб нет')).toBeTruthy();
  expect(calls.find((call) => call.method === 'POST')?.body).toEqual({ action: 'dismiss' });
});

test('a DM report shows the attachments captured with it after the message is gone', async () => {
  stubApi({
    'GET /api/admin/reports': {
      body: {
        ok: true,
        reports: [
          adminReport('r1', 'm1', {
            kind: 'direct_message',
            roomId: null,
            roomName: null,
            text: '',
            deleted: true,
            attachments: [
              { id: 'a1', mimeType: 'image/jpeg', name: 'photo.jpg' },
              { id: 'a2', mimeType: 'application/pdf', name: null },
              { id: 'a3', mimeType: 'application/zip', name: 'evidence.zip', kind: 'file', bytes: 42 }
            ]
          })
        ]
      }
    }
  });
  renderAsStaff(ReportsPage, { props: { onResolved: vi.fn(), onOpenAccount: vi.fn() } }, 'moderator');

  const attachments = await within(await screen.findByRole('article', { name: 'Оскорбления или угрозы' })).findByRole(
    'list',
    { name: 'Вложения' }
  );
  const items = within(attachments).getAllByRole('listitem');
  expect(items.slice(0, 2).map((item) => item.textContent?.replace(/\s+/g, ' ').trim())).toEqual([
    'photo.jpg image/jpeg',
    'Без имени application/pdf'
  ]);
  expect(within(attachments).getByTitle('evidence.zip').textContent).toBe('evidence.zip');
  expect(within(attachments).getByText('42 Б')).toBeTruthy();
  expect(within(attachments).queryByRole('link', { name: 'Скачать файл' })).toBeNull();
});

test('a refused decision leaves the report in place and says why', async () => {
  stubApi({
    'GET /api/admin/reports': { body: { ok: true, reports: [adminReport('r1', 'm1')] } },
    'POST /api/admin/reports/r1/resolve': { status: 500, body: { ok: false, error: 'boom', code: 'internal_error' } }
  });
  renderAsStaff(ReportsPage, { props: { onResolved: vi.fn(), onOpenAccount: vi.fn() } }, 'moderator');

  await userEvent.click(await screen.findByRole('button', { name: 'Удалить сообщение' }));

  const alert = await screen.findByRole('alert');
  expect(alert.textContent).toBeTruthy();
  // The reason stands in the block of the report that was refused, and the report stays.
  expect(within(block('текст m1')).getByRole('alert')).toBe(alert);
});

test('the list asks again every minute', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  let reports = [adminReport('r1', 'm1')];
  stubApi({ 'GET /api/admin/reports': () => ({ body: { ok: true, reports } }) });
  renderAsStaff(ReportsPage, { props: { onResolved: vi.fn(), onOpenAccount: vi.fn() } }, 'moderator');
  await screen.findByRole('list', { name: 'Открытые жалобы' });

  reports = [adminReport('r1', 'm1'), adminReport('r9', 'm9', {}, Date.UTC(2026, 9, 14))];
  await vi.advanceTimersByTimeAsync(60_000);
  await waitFor(() => expect(blocks()).toHaveLength(2));
});

test('the review tells a role without it that the section is not for them', async () => {
  stubApi({
    'GET /api/admin/reports': {
      status: 403,
      body: { ok: false, error: 'Platform administrator access required', code: 'platform_admin_required' }
    }
  });
  renderAsStaff(ReportsPage, { props: { onResolved: vi.fn(), onOpenAccount: vi.fn() } }, 'moderator');
  expect(await screen.findByText('Этот раздел недоступен вашей роли.')).toBeTruthy();
});

test('with no open reports the queue says so on one line', async () => {
  stubApi({ 'GET /api/admin/reports': { body: { ok: true, reports: [] } } });
  renderAsStaff(ReportsPage, { props: { onResolved: vi.fn(), onOpenAccount: vi.fn() } }, 'moderator');
  expect(await screen.findByText('Открытых жалоб нет')).toBeTruthy();
  expect(screen.queryByRole('list', { name: 'Открытые жалобы' })).toBeNull();
});

test('a report with no text, no comment and no author account still has its block', async () => {
  stubApi({
    'GET /api/admin/reports': {
      body: {
        ok: true,
        reports: [adminReport('r1', 'm1', { text: '', authorUserId: null, authorName: '' })].map((r) => ({
          ...r,
          comment: ''
        }))
      }
    }
  });
  renderAsStaff(ReportsPage, { props: { onResolved: vi.fn(), onOpenAccount: vi.fn() } }, 'moderator');
  const [only] = await screen.findAllByRole('article');
  if (!only) throw new Error('one block expected');
  expect(within(only).getByText('(без текста)')).toBeTruthy();
  expect(within(only).queryByRole('button', { name: 'Аккаунт автора' })).toBeNull();
});

test('a failed load of the reports offers to try again', async () => {
  stubApi({ 'GET /api/admin/reports': { status: 500, body: { ok: false, error: 'boom', code: 'internal_error' } } });
  renderAsStaff(ReportsPage, { props: { onResolved: vi.fn(), onOpenAccount: vi.fn() } }, 'moderator');
  expect(await screen.findByRole('button', { name: /Повторить|Попробовать/ })).toBeTruthy();
});
