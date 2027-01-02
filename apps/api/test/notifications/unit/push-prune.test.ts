// What a 404 or 410 from the push service does to a subscription.

import test from 'node:test';
import assert from 'node:assert/strict';
import { createPushService } from '../../../src/lib/push-service.ts';
import { isRecord } from '@voiceroom/shared/guards';

const NOW = 1_800_000_000_000;
const MINUTE = 60_000;
const endpointOf = (device: string) => `https://fcm.googleapis.com/fcm/send/secret-token-${device}`;

type Row = { endpoint: string; keys: { p256dh: string; auth: string }; createdAt: number };
type Attempt = { device: string; ttl: number | undefined };
type Reply = number | 'ok';

const deviceOf = (endpoint: string) => endpoint.slice(endpointOf('').length);

/**
 * A push service on a fake clock. Each device answers with its script in turn,
 * the last entry repeating; a pause only advances the clock.
 */
function harness(
  devices: Record<string, { age: number; replies: Reply[] }>,
  {
    wait,
    onSend,
    markFails = false
  }: { wait?: () => Promise<void>; onSend?: (device: string) => void; markFails?: boolean } = {}
) {
  let time = NOW;
  const rows: Row[] = Object.entries(devices).map(([device, { age }]) => ({
    endpoint: endpointOf(device),
    keys: { p256dh: `secret-p256dh-${device}`, auth: `secret-auth-${device}` },
    createdAt: NOW - age
  }));
  const attempts: Attempt[] = [];
  const pauses: number[] = [];
  const logs: Record<string, unknown>[] = [];
  const marked: string[] = [];
  const log = (fields: unknown) => {
    assert.ok(isRecord(fields));
    logs.push(fields);
  };
  const service = createPushService({
    config: { enabled: true, vapidPublicKey: 'public', privateKey: 'private', subject: 'mailto:test@example.com' },
    logger: { info: log, warn: log },
    now: () => time,
    wait:
      wait ??
      (async (ms) => {
        pauses.push(ms);
        time += ms;
      }),
    store: {
      async listByUserId() {
        return rows.map((row) => ({ ...row }));
      },
      async markSuccess(endpoint) {
        if (markFails) throw new Error('database unavailable');
        marked.push(deviceOf(endpoint));
      },
      async removeByEndpoint(endpoint, registeredAt) {
        const index = rows.findIndex(
          (row) => row.endpoint === endpoint && (registeredAt === undefined || row.createdAt === registeredAt)
        );
        if (index < 0) return false;
        rows.splice(index, 1);
        return true;
      }
    },
    client: {
      setVapidDetails() {},
      async sendNotification({ endpoint }, _payload, options) {
        const device = deviceOf(endpoint);
        const replies = devices[device]?.replies ?? [];
        const reply = replies[Math.min(attempts.filter((a) => a.device === device).length, replies.length - 1)];
        attempts.push({ device, ttl: options?.TTL });
        onSend?.(device);
        if (reply !== 'ok') throw Object.assign(new Error(`refused ${endpoint}`), { statusCode: reply });
      }
    }
  });
  return {
    service,
    rows,
    attempts,
    pauses,
    logs,
    marked,
    stored: () => rows.map((row) => deviceOf(row.endpoint)),
    advance: (ms: number) => {
      time += ms;
    },
    /** Lets the retries, which nothing awaits, run to their end. */
    settle: () => new Promise((resolve) => setImmediate(resolve))
  };
}

const message = { type: 'dm.message', title: 'Bob', body: 'hi' };

for (const status of [404, 410]) {
  test(`a push a recent subscription refused with ${status} is tried again and arrives`, async () => {
    const push = harness({ phone: { age: 4_000, replies: [status, 'ok'] } });
    assert.deepEqual(await push.service.sendToUser('ada', message), { enabled: true, sent: 0, removed: 0 });
    await push.settle();

    assert.equal(push.attempts.length, 2);
    assert.deepEqual(push.pauses, [1_000]);
    assert.deepEqual(push.marked, ['phone']);
    assert.deepEqual(push.stored(), ['phone']);
    assert.equal(push.logs.length, 1);
    const [kept] = push.logs;
    assert.equal(kept?.evt, 'push.subscription_kept');
    assert.equal(kept?.reason, 'recent');
    assert.equal(kept?.statusCode, status);
    assert.equal(kept?.subscriptionAgeMs, 4_000);
  });
}

test('a recent subscription that keeps refusing stays, and is removed by a send after the recent period', async () => {
  const push = harness({ phone: { age: 0, replies: [410] } });
  // Not a failure either: a job that retried would push the other devices again.
  assert.deepEqual(await push.service.sendToUser('ada', message, { strictFailures: true }), {
    enabled: true,
    sent: 0,
    removed: 0
  });
  await push.settle();

  assert.equal(push.attempts.length, 4);
  assert.deepEqual(push.pauses, [1_000, 4_000, 10_000]);
  assert.deepEqual(push.stored(), ['phone']);
  assert.deepEqual(
    push.logs.map((entry) => [entry.evt, entry.attempt]),
    [1, 2, 3, 4].map((attempt) => ['push.subscription_kept', attempt])
  );

  push.advance(10 * MINUTE);
  assert.deepEqual(await push.service.sendToUser('ada', message), { enabled: true, sent: 0, removed: 1 });
  await push.settle();
  assert.equal(push.attempts.length, 5);
  assert.deepEqual(push.stored(), []);
});

test('an older subscription is removed on the first refusal', async () => {
  const push = harness({ phone: { age: 10 * MINUTE, replies: [410] } });
  assert.deepEqual(await push.service.sendToUser('ada', message), { enabled: true, sent: 0, removed: 1 });
  await push.settle();

  assert.equal(push.attempts.length, 1);
  assert.deepEqual(push.stored(), []);
  assert.equal(push.logs.length, 1);
  const [pruned] = push.logs;
  assert.equal(pruned?.evt, 'push.subscription_pruned');
  assert.equal(pruned?.statusCode, 410);
  assert.equal(pruned?.subscriptionAgeMs, 10 * MINUTE);
});

test('a subscription registered again while the send was failing survives', async () => {
  const push = harness(
    { phone: { age: 60 * MINUTE, replies: [410] } },
    {
      onSend: () => {
        for (const row of push.rows) row.createdAt = NOW;
      }
    }
  );
  assert.deepEqual(await push.service.sendToUser('ada', message), { enabled: true, sent: 0, removed: 0 });

  assert.deepEqual(push.stored(), ['phone']);
  assert.deepEqual(
    push.logs.map((entry) => [entry.evt, entry.reason, entry.statusCode]),
    [['push.subscription_kept', 'changed', 410]]
  );
});

test('no retry goes out once the push has expired, and each carries what is left of its lifetime', async () => {
  const ring = harness({ phone: { age: 0, replies: [410] } });
  await ring.service.sendToUser('ada', { type: 'ring' }, { expiresAt: NOW + 6_000 });
  await ring.settle();
  assert.deepEqual(ring.pauses, [1_000, 4_000]);
  assert.deepEqual(
    ring.attempts.map((attempt) => attempt.ttl),
    [6, 5, 1]
  );

  const short = harness({ phone: { age: 0, replies: [410] } });
  await short.service.sendToUser('ada', message, { ttl: 1 });
  await short.settle();
  assert.equal(short.attempts.length, 1);
  assert.deepEqual(short.stored(), ['phone']);
});

test('a retry stops when the subscription is gone, as after its session ended', async () => {
  const push = harness(
    { phone: { age: 0, replies: [410, 'ok'] } },
    {
      wait: async () => {
        push.rows.length = 0;
      }
    }
  );
  await push.service.sendToUser('ada', message);
  await push.settle();
  assert.equal(push.attempts.length, 1);
});

test('a retry that arrived is not repeated when recording its success fails', async () => {
  const push = harness({ phone: { age: 0, replies: [410, 'ok'] } }, { markFails: true });
  await push.service.sendToUser('ada', message);
  await push.settle();
  assert.equal(push.attempts.length, 2);
});

test('the other devices and the caller do not wait for a retry', async () => {
  const push = harness(
    { phone: { age: 0, replies: [410] }, laptop: { age: 60 * MINUTE, replies: ['ok'] } },
    { wait: () => new Promise(() => {}) }
  );
  assert.deepEqual(await push.service.sendToUser('ada', message), { enabled: true, sent: 1, removed: 0 });
  assert.deepEqual(push.marked, ['laptop']);
});

test('the records of kept and removed subscriptions hold no endpoint or keys', async () => {
  const push = harness({
    phone: { age: 0, replies: [410, 500, 'ok'] },
    tablet: { age: 60 * MINUTE, replies: [404] }
  });
  await push.service.sendToUser('ada', message);
  await push.settle();

  assert.deepEqual(push.logs.map((entry) => entry.evt).sort(), [
    'push.send_failed',
    'push.subscription_kept',
    'push.subscription_pruned'
  ]);
  assert.deepEqual(push.marked, ['phone']);
  assert.doesNotMatch(JSON.stringify(push.logs), /secret-(token|p256dh|auth)/);
});
