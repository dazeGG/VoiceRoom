import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';

import { createUserStore } from '../../../src/app/user-store.ts';
import { publicUser } from '../../../src/domains/account/user-records.ts';
import { AVATAR_COLOR_KEYS } from '@voiceroom/shared/validation';
import { runMigrations } from '../../../src/lib/migrate.ts';
import { createTestDatabase } from '../../db-harness.ts';

const SILENT = { log() {}, info() {}, warn() {}, error() {} };

async function createMigratedStore(t: TestContext, options: Partial<Parameters<typeof createUserStore>[0]> = {}) {
  const { cleanup, databaseUrl, pool } = await createTestDatabase(t);
  await runMigrations({ databaseUrl, logger: SILENT });
  const store = createUserStore({ pool, logger: SILENT, ...options });
  t.after(async () => {
    await cleanup();
  });
  return store;
}

test('createUser persists a hashed account and rejects duplicate logins', async (t) => {
  const store = await createMigratedStore(t);

  const created = await store.createUser({ login: 'vovosh', displayName: 'Вова', password: 'password123' });
  assert.ok(created.user);
  assert.equal(created.status, 'created');
  assert.equal(created.user.login, 'vovosh');
  assert.equal(created.user.displayName, 'Вова');
  assert.ok(created.user.id);
  assert.ok(AVATAR_COLOR_KEYS.includes(created.user.avatarColorKey));

  const duplicate = await store.createUser({ login: 'vovosh', password: 'another-password' });
  assert.equal(duplicate.status, 'login_taken');
  assert.equal(duplicate.user, null);
});

test('verifyCredentials authenticates only with the correct password', async (t) => {
  const store = await createMigratedStore(t);
  await store.createUser({ login: 'ada', password: 'lovelace-1843' });

  assert.ok(await store.verifyCredentials('ada', 'lovelace-1843'));
  assert.equal(await store.verifyCredentials('ada', 'wrong'), null);
  assert.equal(await store.verifyCredentials('ghost', 'whatever'), null);
});

test('updateDisplayName renames the account and tolerates an empty name', async (t) => {
  const store = await createMigratedStore(t);
  const { user } = await store.createUser({ login: 'vovosh', displayName: 'Вова', password: 'password123' });
  assert.ok(user);

  const renamed = await store.updateDisplayName({ userId: user.id, displayName: 'Вовощ' });
  assert.ok(renamed);
  assert.equal(renamed.displayName, 'Вовощ');
  assert.equal(renamed.id, user.id);
  assert.equal((await store.getUserById(user.id))?.displayName, 'Вовощ');

  const cleared = await store.updateDisplayName({ userId: user.id, displayName: '' });
  assert.ok(cleared);
  assert.equal(cleared.displayName, '');

  const missing = await store.updateDisplayName({ userId: crypto.randomUUID(), displayName: 'ghost' });
  assert.equal(missing, null);
});

test('changePassword rotates the credential only after verifying the current one', async (t) => {
  const store = await createMigratedStore(t);
  const { user } = await store.createUser({ login: 'ada', password: 'lovelace-1843' });
  assert.ok(user);

  const wrong = await store.changePassword({
    userId: user.id,
    currentPassword: 'not-the-password',
    newPassword: 'analytical-engine'
  });
  assert.equal(wrong.status, 'invalid_password');
  assert.ok(await store.verifyCredentials('ada', 'lovelace-1843'));

  const session = await store.createSession({
    credentialProof: { userId: user.id, passwordHash: user.passwordHash },
    now: 1000
  });

  const updated = await store.changePassword({
    userId: user.id,
    currentPassword: 'lovelace-1843',
    newPassword: 'analytical-engine'
  });
  assert.equal(updated.status, 'updated');
  assert.equal(await store.verifyCredentials('ada', 'lovelace-1843'), null);
  assert.ok(await store.verifyCredentials('ada', 'analytical-engine'));
  assert.equal(await store.getSessionUser(session.token, 1500), null);

  const missing = await store.changePassword({
    userId: crypto.randomUUID(),
    currentPassword: 'whatever',
    newPassword: 'whatever-else'
  });
  assert.equal(missing.status, 'not_found');
});

test('sessions resolve to their user and expire', async (t) => {
  const store = await createMigratedStore(t, { sessionTtlMs: 1000 });
  const { user } = await store.createUser({ login: 'grace', password: 'cobol-1959' });
  assert.ok(user);

  const session = await store.createSession({
    credentialProof: { userId: user.id, passwordHash: user.passwordHash },
    now: 1000
  });
  const resolved = await store.getSessionUser(session.token, 1500);
  assert.ok(resolved);
  assert.ok(resolved.user);
  assert.ok(resolved);
  assert.equal(resolved.user.id, user.id);
  assert.equal(resolved.user.login, 'grace');
  assert.ok(AVATAR_COLOR_KEYS.includes(resolved.user.avatarColorKey));

  const expired = await store.getSessionUser(session.token, 5000);
  assert.equal(expired, null);
});

test('deleteSession and pruneSessions remove session rows', async (t) => {
  const store = await createMigratedStore(t, { sessionTtlMs: 1000 });
  const { user } = await store.createUser({ login: 'linus', password: 'kernel-1991' });
  assert.ok(user);

  const active = await store.createSession({
    credentialProof: { userId: user.id, passwordHash: user.passwordHash },
    now: 2000
  });
  assert.equal(await store.deleteSession(active.token), true);
  assert.equal(await store.getSessionUser(active.token, 2500), null);

  await store.createSession({ credentialProof: { userId: user.id, passwordHash: user.passwordHash }, now: 1000 });
  assert.equal(await store.pruneSessions(5000), 1);
});

test('publicUser never leaks the password hash', async (t) => {
  const store = await createMigratedStore(t);
  const { user } = await store.createUser({ login: 'safe', password: 'no-leak-please' });
  assert.ok(user);
  const exposed = publicUser(user);
  assert.ok(exposed);
  assert.equal('passwordHash' in exposed, false);
  assert.deepEqual(Object.keys(exposed).sort(), [
    'avatarAccent',
    'avatarColorKey',
    'avatarUrl',
    'createdAt',
    'displayName',
    'dnd',
    'doNotDisturb',
    'hat',
    'heartHat',
    'id',
    'login',
    'presenceStatus'
  ]);
  assert.equal(exposed.presenceStatus, 'online');
  assert.ok(AVATAR_COLOR_KEYS.some((key) => key === exposed.avatarColorKey));
});

test('createUser accepts a valid injected avatar color for deterministic callers', async (t) => {
  const store = await createMigratedStore(t);
  const { user } = await store.createUser({ login: 'colorful', avatarColorKey: 'rose', password: 'password123' });
  assert.ok(user);
  assert.equal(user.avatarColorKey, 'rose');
  assert.equal(publicUser(user)?.avatarColorKey, 'rose');
});
