// Web Push must stop with the session that registered it, however it ends.

import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { createUserStore } from '../../../src/app/user-store.ts';
import { createAccountStandingRepository } from '../../../src/domains/account/account-standing.repository.ts';
import { createPushSubscriptionRepository } from '../../../src/domains/notifications/push-subscription.repository.ts';
import { runMigrations } from '../../../src/lib/migrate.ts';
import { createPushService } from '../../../src/lib/push-service.ts';
import { createTestDatabase } from '../../db-harness.ts';

const SILENT = { log() {}, info() {}, warn() {}, error() {} };
const PASSWORD = 'password123';
const endpointOf = (device: string) => `https://fcm.googleapis.com/fcm/send/${device}`;

async function setup(t: TestContext) {
  const { cleanup, databaseUrl, pool } = await createTestDatabase(t);
  t.after(() => cleanup());
  await runMigrations({ databaseUrl, logger: SILENT });
  const users = createUserStore({ pool, logger: SILENT });
  const pushes = createPushSubscriptionRepository({ pool });
  const { user } = await users.createUser({ login: 'ada', password: PASSWORD });
  assert.ok(user);
  const userId = user.id;

  const reached: string[] = [];
  const service = createPushService({
    store: pushes,
    config: { enabled: true, vapidPublicKey: 'public', privateKey: 'private', subject: 'mailto:test@example.com' },
    logger: SILENT,
    client: {
      setVapidDetails() {},
      async sendNotification({ endpoint }) {
        reached.push(endpoint);
      }
    }
  });
  /** The devices a message push reaches now. */
  async function delivered(): Promise<string[]> {
    reached.length = 0;
    await service.sendToUser(userId, { type: 'dm.message', title: 'Bob', body: 'secret' });
    return reached.map((endpoint) => endpoint.slice(endpointOf('').length)).sort();
  }
  const signIn = (now?: number) =>
    users.createSession({
      credentialProof: { userId, passwordHash: user.passwordHash },
      ...(now === undefined ? {} : { now })
    });
  const subscribe = (device: string, sessionId?: string) =>
    pushes.register({
      userId,
      ...(sessionId === undefined ? {} : { sessionId }),
      subscription: { endpoint: endpointOf(device), keys: { p256dh: `key-${device}`, auth: `auth-${device}` } }
    });
  async function device(name: string) {
    const session = await signIn();
    assert.equal((await subscribe(name, session.publicId)).status, 'subscribed');
    return session;
  }
  return { delivered, device, pool, pushes, signIn, subscribe, userId, users };
}

test('ending one session stops its push and leaves the other devices alone', async (t) => {
  const { delivered, device, userId, users } = await setup(t);
  await device('laptop');
  const stranger = await device('stranger');
  assert.deepEqual(await delivered(), ['laptop', 'stranger']);
  assert.equal((await users.revokeSession({ userId, publicId: stranger.publicId })).status, 'revoked');
  assert.deepEqual(await delivered(), ['laptop']);
});

test('ending the other sessions leaves push on the current device only', async (t) => {
  const { delivered, device, subscribe, userId, users } = await setup(t);
  const laptop = await device('laptop');
  await device('stranger');
  await device('tablet');
  await subscribe('legacy');
  await users.revokeOtherSessions({ userId, keepTokenHash: laptop.tokenHash });
  assert.deepEqual(await delivered(), ['laptop']);
});

test('«Это не я» stops push to the denied sign-in', async (t) => {
  const { delivered, device, subscribe, userId, users } = await setup(t);
  const laptop = await device('laptop');
  await subscribe('legacy');
  await users.recordLogin({ userId, sessionPublicId: laptop.publicId, kind: 'register' });
  const stranger = await device('stranger');
  const { alert } = await users.recordLogin({
    userId,
    sessionPublicId: stranger.publicId,
    userAgent: 'Mozilla/5.0 (X11; Linux x86_64; rv:142.0) Gecko/20100101 Firefox/142.0',
    locationLabel: 'Elsewhere'
  });
  assert.ok(alert);
  const denied = await users.resolveLoginAlert({
    userId,
    alertId: alert.id,
    resolution: 'denied',
    currentSessionPublicId: laptop.publicId
  });
  assert.equal(denied.revokedTokenHash, stranger.tokenHash);
  assert.deepEqual(await delivered(), ['laptop']);
});

test('an administrator signing the account out stops push everywhere', async (t) => {
  const { delivered, device, pool, subscribe, userId } = await setup(t);
  await device('laptop');
  await device('stranger');
  await subscribe('legacy');
  assert.equal(await createAccountStandingRepository({ pool }).endAllSessions(userId), 2);
  assert.deepEqual(await delivered(), []);
});

test('a sign-out or an expired session stops push without waiting for a cleanup', async (t) => {
  const { delivered, device, pool, users } = await setup(t);
  const laptop = await device('laptop');
  const tablet = await device('tablet');
  await device('phone');
  await users.deleteSession(laptop.token);
  await pool.query("UPDATE sessions SET expires_at = now() - interval '1 minute' WHERE id = $1", [tablet.tokenHash]);
  assert.deepEqual(await delivered(), ['phone']);
});

test('a subscription of an unknown session is delivered until a session is revoked, then has to register again', async (t) => {
  const { delivered, device, signIn, subscribe, userId, users } = await setup(t);
  await device('laptop');
  await subscribe('legacy');
  assert.deepEqual(await delivered(), ['laptop', 'legacy']);
  const stranger = await signIn();
  await users.revokeSession({ userId, publicId: stranger.publicId });
  assert.deepEqual(await delivered(), ['laptop']);

  const again = await signIn();
  await subscribe('legacy', again.publicId);
  assert.deepEqual(await delivered(), ['laptop', 'legacy']);
});

test('a revoked session cannot register push, and a browser that signs in again moves to its new session', async (t) => {
  const { delivered, device, signIn, subscribe, userId, users } = await setup(t);
  const first = await device('laptop');
  const second = await signIn();
  assert.equal((await subscribe('laptop', second.publicId)).status, 'subscribed');
  await users.revokeSession({ userId, publicId: first.publicId });
  assert.deepEqual(await delivered(), ['laptop']);
  assert.equal((await subscribe('stranger', first.publicId)).status, 'invalid_session');
  assert.deepEqual(await delivered(), ['laptop']);
});

test('a subscription that names no session stops once no session could be as old', async (t) => {
  const { delivered, device, pool, subscribe } = await setup(t);
  await device('laptop');
  await subscribe('recent');
  await subscribe('forgotten');
  await pool.query("UPDATE push_subscriptions SET created_at = now() - interval '31 days' WHERE endpoint = $1", [
    endpointOf('forgotten')
  ]);
  assert.deepEqual(await delivered(), ['laptop', 'recent']);
});

test('a browser that registers again while another session is ended keeps its push', async (t) => {
  const { delivered, device, signIn, subscribe, userId, users } = await setup(t);
  const laptop = await device('laptop');
  for (let round = 0; round < 40; round += 1) {
    // Bound to the session about to end, the row moves to the live one at the same moment.
    const stranger = await signIn();
    await subscribe('laptop', stranger.publicId);
    await Promise.all([
      subscribe('laptop', laptop.publicId),
      new Promise((resolve) => setTimeout(resolve, round % 4)).then(() =>
        users.revokeSession({ userId, publicId: stranger.publicId })
      )
    ]);
    assert.deepEqual(await delivered(), ['laptop'], `round ${round}`);
  }
});
