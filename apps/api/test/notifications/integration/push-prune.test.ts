// Removing a refused subscription must not take one registered since.

import test from 'node:test';
import assert from 'node:assert/strict';
import { createUserStore } from '../../../src/app/user-store.ts';
import { createPushSubscriptionRepository } from '../../../src/domains/notifications/push-subscription.repository.ts';
import { createTestDatabase } from '../../db-harness.ts';

const SILENT = { log() {}, info() {}, warn() {}, error() {} };
const ENDPOINT = 'https://fcm.googleapis.com/fcm/send/phone';

test('a removal based on an earlier registration leaves the newer one', async (t) => {
  const { cleanup, pool } = await createTestDatabase(t);
  t.after(() => cleanup());
  const { user } = await createUserStore({ pool, logger: SILENT }).createUser({
    login: 'ada',
    password: 'password123'
  });
  assert.ok(user);
  const pushes = createPushSubscriptionRepository({ pool });
  const register = () =>
    pushes.register({ userId: user.id, subscription: { endpoint: ENDPOINT, keys: { p256dh: 'p', auth: 'a' } } });
  const registeredAt = async () => {
    const [row] = await pushes.listByUserId(user.id);
    assert.ok(row);
    return row.createdAt;
  };

  await register();
  await pool.query("UPDATE push_subscriptions SET created_at = now() - interval '1 hour'");
  const first = await registeredAt();
  await register();

  assert.equal(await pushes.removeByEndpoint(ENDPOINT, first), false);
  // The stored time has microseconds that `createdAt` drops.
  assert.equal(await pushes.removeByEndpoint(ENDPOINT, await registeredAt()), true);
  assert.deepEqual(await pushes.listByUserId(user.id), []);
});
