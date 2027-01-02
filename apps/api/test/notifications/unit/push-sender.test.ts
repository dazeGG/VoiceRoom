// A Web Push about a person carries what its icon needs, and only where the
// notification names them.

import assert from 'node:assert/strict';
import test from 'node:test';

import { OFFICIAL_ACCOUNT_ID } from '@voiceroom/shared/official-account';
import { isRecord } from '@voiceroom/shared/guards';
import { createNotificationDispatch } from '../../../src/domains/notifications/notification-dispatch.ts';
import type { DeviceTokenRepository } from '../../../src/domains/notifications/device-token.repository.ts';
import { createNativePushService } from '../../../src/domains/notifications/native-push.service.ts';
import { pushSender } from '../../../src/domains/notifications/push-sender.policy.ts';
import type { createCallPushRepository } from '../../../src/domains/rings/call-push.repository.ts';
import { createCallPushService } from '../../../src/domains/rings/call-push.service.ts';
import type { RingRepository } from '../../../src/domains/rings/ring.repository.ts';
import { createRingService } from '../../../src/domains/rings/ring.service.ts';
import { createFriendsService, type FriendStore } from '../../../src/domains/social/friends.service.ts';
import { createPushService } from '../../../src/lib/push-service.ts';
import { fake, publicUser, recordingLogger, storedUser } from '../../fakes/index.ts';

type DeviceToken = Awaited<ReturnType<DeviceTokenRepository['listByUserId']>>[number];
const KEY = 'av_11111111-1111-4111-8111-111111111111_0a1b2c3d.webp';
const ADA = storedUser({ id: 'ada', login: 'ada', displayName: 'Ада', avatarKey: KEY, avatarColorKey: 'teal' });
const SENDER = { name: 'Ада', colorKey: 'teal', avatarUrl: `/api/avatars/${KEY}` };

type Payload = Record<string, unknown>;

function dispatchHarness(privateNotifications: boolean) {
  const sent: Payload[] = [];
  const dispatch = createNotificationDispatch({
    push: () => ({
      config: { enabled: true },
      async sendToUser(_userId, payload) {
        sent.push(payload);
      }
    }),
    preferences: async () => ({ mutedPeerIds: [], privateNotifications }),
    notifyUser: () => 1,
    logger: () => recordingLogger()
  });
  return { sent, dispatch };
}

const settled = () => new Promise((resolve) => setImmediate(resolve));

test('the sender is the display name or login, the colour and the avatar path', () => {
  assert.deepEqual(pushSender(ADA), SENDER);
  assert.deepEqual(pushSender({ id: 'u', login: 'bob' }), { name: 'bob', colorKey: 'blurple', avatarUrl: null });
  assert.equal(pushSender({ id: 'u', login: '', displayName: '' }), undefined);
  assert.equal(pushSender(null), undefined);
  assert.equal(pushSender({ id: OFFICIAL_ACCOUNT_ID, login: 'voiceroom' }), undefined);
});

test('a direct message carries its sender, also under private text, where the title names them', async () => {
  for (const privateNotifications of [false, true]) {
    const { sent, dispatch } = dispatchHarness(privateNotifications);
    await dispatch.broadcastDmNotification('r1', ADA, { id: 'm1', body: 'секрет', createdAt: 1 });
    await settled();
    assert.equal(sent[0]?.title, 'Ада');
    assert.deepEqual(sent[0]?.sender, SENDER);
    assert.equal('titleNamesSender' in (sent[0] ?? {}), false);
  }
});

test('a friend push carries its sender, except under private text, which drops the name', async () => {
  for (const type of ['sent', 'accepted'] as const) {
    for (const privateNotifications of [false, true]) {
      const { sent, dispatch } = dispatchHarness(privateNotifications);
      const friends = createFriendsService({
        ...fake<Parameters<typeof createFriendsService>[0]>(),
        friends: () =>
          fake<FriendStore>({
            async sendRequest() {
              return type === 'sent'
                ? { status: 'sent', requestId: 'r1', user: publicUser('bob') }
                : { status: 'accepted', user: publicUser('bob') };
            }
          }),
        invalidateTyping: () => {},
        notifyUser: () => {},
        queuePush: dispatch.queuePush
      });
      await friends.sendRequest(ADA, { userId: 'bob', login: '' });
      await settled();
      assert.deepEqual(sent[0]?.sender, privateNotifications ? undefined : SENDER);
      if (privateNotifications) assert.doesNotMatch(JSON.stringify(sent[0]), /Ада|avatars/);
    }
  }
});

test('a ring carries the caller, also under private text, where the title names them', async () => {
  for (const privateNotifications of [false, true]) {
    const { sent, dispatch } = dispatchHarness(privateNotifications);
    const rings = createRingService({
      ...fake<Parameters<typeof createRingService>[0]>(),
      repository: () =>
        fake<RingRepository>({
          async create() {
            return {
              status: 'rung',
              ring: fake<Awaited<ReturnType<RingRepository['act']>> & object>({
                id: 'ring1',
                expiresAt: Date.now() + 60_000
              }),
              replay: false,
              message: null,
              room: { name: 'Кухня', emoji: '' },
              startedAsStrangers: false
            };
          }
        }),
      invalidateTyping: () => {},
      notifyUser: () => {},
      prepareWebPush: dispatch.preparedPush,
      ttlMs: 60_000,
      windowMs: 0,
      maxCount: 0
    });
    await rings.create(ADA, 'room1', 'bob');
    await settled();
    assert.equal(sent[0]?.title, 'Ада зовёт вас');
    assert.deepEqual(sent[0]?.sender, SENDER);
  }
});

test('a call and a missed call carry the caller unless private text hides the name', async () => {
  for (const kind of ['call-incoming', 'call-missed', 'call-dismissal'] as const) {
    for (const privateNotifications of [false, true]) {
      const sent: Payload[] = [];
      let lookups = 0;
      const calls = createCallPushService({
        pool: () => fake<NonNullable<ReturnType<Parameters<typeof createCallPushService>[0]['pool']>>>(),
        createRepository: () =>
          fake<ReturnType<typeof createCallPushRepository>>({
            async claim() {
              return fake<NonNullable<Awaited<ReturnType<ReturnType<typeof createCallPushRepository>['claim']>>>>({
                kind,
                recipient_user_id: 'bob',
                ring_id: '5acc9260-4005-4551-84ef-006e7d7f848b',
                revision: 1,
                deadline: new Date(Date.now() + 60_000)
              });
            },
            async current() {
              return { peerId: 'ada', attempt: 1, dismissMissed: false };
            },
            async finish() {}
          }),
        preferences: async () => ({ privateNotifications }),
        findUser: async () => {
          lookups += 1;
          return ADA;
        },
        webPush: async (_userId, payload) => void sent.push(payload),
        nativePush: async () => {}
      });
      await calls.drainOnce();
      const named = kind !== 'call-dismissal' && !privateNotifications;
      assert.deepEqual(sent[0]?.sender, named ? SENDER : undefined, `${kind} private=${privateNotifications}`);
      assert.equal(lookups, kind === 'call-dismissal' ? 0 : 1);
    }
  }
});

test('a push too large to encrypt goes without its sender', async () => {
  const bodies: string[] = [];
  const service = createPushService({
    config: { enabled: true, subject: 'mailto:test@example.test', vapidPublicKey: 'test', privateKey: 'test' },
    store: {
      async listByUserId() {
        return [{ endpoint: 'https://fcm.googleapis.com/fcm/send/one', keys: { p256dh: 'a', auth: 'b' } }];
      },
      async removeByEndpoint() {},
      async markSuccess() {}
    },
    client: {
      setVapidDetails() {},
      async sendNotification(_subscription, body) {
        bodies.push(body);
      }
    }
  });
  const fits = 'x'.repeat(3900);
  await service.sendToUser('bob', { body: 'short', sender: SENDER });
  await service.sendToUser('bob', { body: fits, sender: SENDER });
  assert.deepEqual(JSON.parse(bodies[0] ?? ''), { body: 'short', sender: SENDER });
  assert.deepEqual(JSON.parse(bodies[1] ?? ''), { body: fits });
});

test('the Android push is the same with and without a sender', async () => {
  const messages: unknown[] = [];
  const service = createNativePushService({
    config: { enabled: true, projectId: 'p', serviceToken: 's' },
    tokens: () => ({
      async listByUserId() {
        return [fake<DeviceToken>({ provider: 'rustore', token: 't' })];
      },
      async removeToken() {}
    }),
    client: {
      async send(message) {
        messages.push(message);
        return { outcome: 'sent', httpStatus: 200, status: '', message: '' };
      }
    }
  });
  const dm = { type: 'dm.message', title: 'Ада', body: 'привет', url: '/?dm=ada', dedupeKey: 'dm:1' };
  await service.sendToUser('bob', dm);
  await service.sendToUser('bob', { ...dm, sender: SENDER });
  assert.equal(messages.length, 2);
  assert.ok(isRecord(messages[0]));
  assert.deepEqual(messages[1], messages[0]);
});
