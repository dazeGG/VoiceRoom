import { beforeEach, expect, test } from 'vitest';
import { stubFetch } from '../fixtures/fetch.ts';
import { authUser } from '../fixtures/users.ts';
import { freshImport } from '../helpers/fresh-module.ts';

const loadSessionModule = async () => {
  const module = await freshImport(() => import('../../src/features/auth/session.store.ts'));
  return module.useSessionStore();
};

beforeEach(() => localStorage.clear());

test('the first load asks the server once, even for concurrent callers', async () => {
  const { calls } = stubFetch({ '/api/auth/me': { body: { ok: true, user: authUser() } } });
  const session = await loadSessionModule();
  const { loadSession } = session;

  const [first, second] = await Promise.all([loadSession(), loadSession()]);

  expect(calls).toHaveLength(1);
  expect(first?.login).toBe('anya');
  expect(second).toBe(first);
  expect(session).toMatchObject({ loaded: true, user: { login: 'anya' } });
  // Loaded state answers later calls without another request.
  await loadSession();
  expect(calls).toHaveLength(1);
});

test('reading the signed-in account leaves the remembered guest name and auth marker intact', async () => {
  localStorage.setItem('voice-room:name', 'Ada');
  stubFetch({ '/api/auth/me': { body: { ok: true, user: authUser({ displayName: '  ', login: 'boris' }) } } });
  const { loadSession } = await loadSessionModule();

  expect(await loadSession()).toMatchObject({ login: 'boris' });

  expect(localStorage.getItem('voice-room:name')).toBe('Ada');
  expect(Object.keys(localStorage).sort()).toEqual(['voice-room:name']);
});

test('a failed session check is reported, not shown as a signed-out visitor', async () => {
  stubFetch({ '/api/auth/me': { status: 502 } });
  const session = await loadSessionModule();
  const { loadSession } = session;

  await expect(loadSession()).rejects.toThrow('Не удалось проверить сессию');
  expect(session.loaded).toBe(true);
  expect(session.user).toBeNull();
});

test('a forced reload asks again and signing out preserves the remembered guest name', async () => {
  localStorage.setItem('voice-room:name', 'Ada');
  const { calls } = stubFetch({ '/api/auth/me': { body: { ok: true, user: authUser() } } });
  const session = await loadSessionModule();
  const { clearSession, loadSession } = session;

  await loadSession();
  await loadSession(true);
  expect(calls).toHaveLength(2);

  clearSession();
  expect(session).toMatchObject({ loaded: true, user: null });
  expect(localStorage.getItem('voice-room:name')).toBe('Ada');
});

test('signing out forgets attachment drafts, so the next person on this computer cannot see them', async () => {
  stubFetch({ '/api/auth/me': { body: { ok: true, user: authUser() } } });
  const { clearSession, loadSession } = await loadSessionModule();
  await loadSession();
  localStorage.setItem('voice-room:attachment-drafts:dm:user-2', JSON.stringify([{ id: 'att-1' }]));
  localStorage.setItem('voice-room:theme', 'dark');

  clearSession();

  expect(localStorage.getItem('voice-room:attachment-drafts:dm:user-2')).toBeNull();
  expect(localStorage.getItem('voice-room:theme')).toBe('dark');
});
