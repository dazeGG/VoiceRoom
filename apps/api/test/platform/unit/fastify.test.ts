process.env.ROOM_CREATE_POW_DIFFICULTY = '0';

import test from 'node:test';
import assert from 'node:assert/strict';

const { createApiApp, createApiServer } = await import('../../../src/server.ts');
const { withRosterPeer } = await import('../../roster-harness.ts');
import { PUBLIC_CAPABILITY_KEYS } from '@voiceroom/shared/contracts/ops';
import type { WsConnection } from '../../../src/realtime/registry.ts';
import { fake, notificationPreferences } from '../../fakes/index.ts';
import { checked } from '../../helpers/checked.ts';
import { Failure } from '@voiceroom/shared/contracts/http';
import { Health } from '@voiceroom/shared/contracts/ops';
import { RoomCreated } from '@voiceroom/shared/contracts/rooms';
import { DirectMessageAnswer, RoomMessageAnswer } from '@voiceroom/shared/contracts/messages';
import { FriendRequestSent } from '@voiceroom/shared/contracts/social';
import type { PresenceStatus } from '@voiceroom/shared/contracts/users';
import { Muted, Preferences } from '@voiceroom/shared/contracts/notifications';
import type { StoreOverrides } from '../../../src/app/service-registry.ts';
import type { createPushSubscriptionRepository } from '../../../src/domains/notifications/push-subscription.repository.ts';

type RoomStoreFake = NonNullable<StoreOverrides['store']>;
type PushSubscriptionRepository = ReturnType<typeof createPushSubscriptionRepository>;
const { resetMetricsForTest } = await import('../../../src/lib/metrics.ts');

function createFakeStore(): RoomStoreFake {
  const rooms = new Map<string, Record<string, unknown>>();
  async function createRoom({
    creatorIp,
    isStatic,
    roomId,
    name = '',
    now = Date.now()
  }: {
    creatorIp?: unknown;
    isStatic?: boolean;
    roomId?: string;
    name?: unknown;
    now?: number;
  }) {
    const room = {
      createdAt: now,
      creatorIp,
      emptySince: now,
      id: roomId,
      isStatic,
      name,
      messages: [],
      peers: new Map<string, unknown>(),
      updatedAt: now
    };
    rooms.set(roomId ?? '', room);
    return { ...room, peers: new Map<string, unknown>() };
  }
  return {
    async countQuotaRoomsForIp() {
      return 0;
    },
    async countRooms() {
      return rooms.size;
    },
    createRoom,
    async createRoomWithQuota(options) {
      const room = await createRoom(options);
      return { room, status: 'created' };
    },
    async getRoom(roomId) {
      const room = rooms.get(roomId);
      return room ? { ...room, peers: new Map<string, unknown>() } : null;
    },
    async getOrCreatePeerIdentity({ peerId, sessionToken }) {
      if (typeof sessionToken === 'string' && sessionToken.startsWith('bad')) {
        return { identity: null, status: 'token_mismatch' };
      }
      return { identity: { avatarColorKey: 'blurple', peerId }, status: 'created' };
    },
    normalizeGatePrincipal(input) {
      const { accountUserId, guestPrincipalId } = input ?? {};
      return accountUserId
        ? { principalId: accountUserId, principalType: 'account' }
        : { principalId: guestPrincipalId, principalType: 'guest' };
    },
    async findActiveRoomBan() {
      return null;
    },
    async isRoomServerMuted() {
      return false;
    },
    async markRoomActive() {},
    async markRoomEmpty() {},
    async pruneRooms() {},
    async listSummaryRecipientUserIds() {
      return [];
    }
  };
}

test('createApiApp exposes a Fastify app with inject-based routes', async (t) => {
  const app = createApiApp({ store: createFakeStore() });
  t.after(() => app.close());

  const health = await app.inject({ method: 'GET', url: '/api/healthz' });
  assert.equal(health.statusCode, 200);
  assert.equal(checked(Health, health.json()).ok, true);

  const created = await app.inject({
    method: 'POST',
    url: '/api/rooms',
    payload: { isStatic: false }
  });
  assert.equal(created.statusCode, 201);
  assert.equal(checked(RoomCreated, created.json()).ok, true);

  const legacyVisualRoom = await app.inject({
    method: 'POST',
    url: '/api/rooms',
    payload: { isStatic: false, roomPresetKey: 'game-indigo', emoji: '🎮' }
  });
  assert.equal(legacyVisualRoom.statusCode, 201);
  assert.equal('emoji' in legacyVisualRoom.json(), false);
  assert.equal('roomPresetKey' in legacyVisualRoom.json(), false);
});

// The id is the only thing tying a user's report to a request, and it is
// useless unless the client actually receives it — on success, on failure and
// on the not-found handler alike.
test('every response carries the request id the server logged it under', async (t) => {
  const app = createApiApp({ store: createFakeStore() });
  t.after(() => app.close());

  const generated = await app.inject({ method: 'GET', url: '/api/healthz' });
  assert.match(String(generated.headers['x-request-id'] ?? ''), /^[A-Za-z0-9._-]{1,64}$/);

  const supplied = await app.inject({
    method: 'GET',
    url: '/api/healthz',
    headers: { 'x-request-id': 'probe-abc_123.4' }
  });
  assert.equal(supplied.headers['x-request-id'], 'probe-abc_123.4');

  // An id that could forge a log line is replaced rather than echoed.
  const forged = `bad id${String.fromCharCode(10)}level=30`;
  const hostile = await app.inject({
    method: 'GET',
    url: '/api/healthz',
    headers: { 'x-request-id': forged }
  });
  assert.notEqual(hostile.headers['x-request-id'], forged);
  assert.match(String(hostile.headers['x-request-id'] ?? ''), /^[A-Za-z0-9._-]{1,64}$/);

  // A 4xx is exactly the response a user is most likely to report.
  const missing = await app.inject({ method: 'GET', url: '/api/does-not-exist' });
  assert.equal(missing.statusCode, 404);
  assert.match(String(missing.headers['x-request-id'] ?? ''), /^[A-Za-z0-9._-]{1,64}$/);
});

test('healthz says the replica is serving and nothing about the topology behind it', async (t) => {
  const app = createApiApp({ store: createFakeStore() });
  t.after(() => app.close());

  const health = await app.inject({ method: 'GET', url: '/api/healthz' });
  assert.equal(health.statusCode, 200);
  assert.deepEqual(Object.keys(health.json()).sort(), ['livekit', 'ok']);
});

test('the capability route answers every feature on, for clients that still ask', async (t) => {
  const app = createApiApp({ store: createFakeStore() });
  t.after(() => app.close());

  const response = await app.inject({ method: 'GET', url: '/api/capabilities' });
  assert.equal(response.statusCode, 200);
  assert.equal(response.headers['cache-control'], 'no-store');
  assert.deepEqual(response.json(), {
    contractVersion: 1,
    apiVersion: '2.5.0',
    features: Object.fromEntries(PUBLIC_CAPABILITY_KEYS.map((key) => [key, true]))
  });
});

test('production cursor HMAC resolution has no membership fallback secret', async () => {
  const { resolveCursorHmacKeys } = await import('../../../src/app/config.ts');

  assert.throws(
    () =>
      resolveCursorHmacKeys({
        context: 'membership',
        env: { NODE_ENV: 'production', LIVEKIT_GATE_SECRET: 'too-short' }
      }),
    /VOICE_ROOM_CURSOR_HMAC_KEYS is required in production/
  );

  assert.throws(
    () =>
      resolveCursorHmacKeys({
        context: 'history',
        env: { NODE_ENV: 'production', LIVEKIT_GATE_SECRET: 'x'.repeat(64) }
      }),
    /VOICE_ROOM_CURSOR_HMAC_KEYS is required in production/
  );

  assert.equal(
    resolveCursorHmacKeys({
      context: 'membership',
      env: { NODE_ENV: 'production', VOICE_ROOM_CURSOR_HMAC_KEYS: 'configured-key' }
    }),
    'configured-key'
  );
});

test('createApiServer keeps the legacy http server contract while exposing app/inject', async () => {
  const server = createApiServer({ store: createFakeStore() });
  assert.equal(server.listening, false);
  assert.equal(typeof server.listen, 'function');
  assert.equal(typeof server.inject, 'function');
  assert.equal(typeof server.app.inject, 'function');
  await server.app.ready();
  await server.app.close();
});

test('push subscription routes require auth and validate subscription payloads', async (t) => {
  const writes: Parameters<PushSubscriptionRepository['upsert']>[0][] = [];
  const removals: Parameters<PushSubscriptionRepository['remove']>[0][] = [];
  const app = createApiApp({
    store: createFakeStore(),
    users: {
      async getSessionUser(token) {
        if (token === 'push-session')
          return { user: { id: 'user-1' }, session: { publicId: 'pub-1', tokenHash: 'hash-1' } };
        if (token === 'push-rate-session')
          return { user: { id: 'user-rate-limit' }, session: { publicId: 'pub-2', tokenHash: 'hash-2' } };
        return null;
      }
    },
    pushes: {
      async register(input) {
        writes.push(input);
        return {
          status: 'subscribed',
          registration: { protocol: 1, locale: 'ru', version: '11111111-1111-4111-8111-111111111111' }
        };
      },
      async remove(input) {
        removals.push(input);
        return true;
      }
    },
    push: { config: { enabled: true, vapidPublicKey: 'public-key' }, async sendToUser() {} }
  });
  t.after(() => app.close());

  const config = await app.inject({ method: 'GET', url: '/api/push/config' });
  assert.deepEqual(config.json(), { enabled: true, vapidPublicKey: 'public-key' });
  assert.equal((await app.inject({ method: 'POST', url: '/api/push/subscriptions', payload: {} })).statusCode, 401);
  assert.equal(
    (
      await app.inject({
        method: 'POST',
        url: '/api/push/subscriptions',
        headers: { cookie: 'vr_session=push-session' },
        payload: { subscription: { endpoint: 'javascript:alert(1)', keys: { p256dh: 'key', auth: 'auth' } } }
      })
    ).statusCode,
    400
  );

  const created = await app.inject({
    method: 'POST',
    url: '/api/push/subscriptions',
    headers: { cookie: 'vr_session=push-session', 'user-agent': 'test-browser' },
    payload: {
      subscription: { endpoint: 'https://fcm.googleapis.com/fcm/send/device', keys: { p256dh: 'key', auth: 'auth' } }
    }
  });
  assert.equal(created.statusCode, 201);
  assert.equal(writes[0]?.userId, 'user-1');
  assert.equal(writes[0]?.sessionId, 'pub-1', 'the subscription belongs to the session that registered it');
  assert.equal(writes[0]?.metadata?.userAgent, 'test-browser');

  const removed = await app.inject({
    method: 'DELETE',
    url: '/api/push/subscriptions',
    headers: { cookie: 'vr_session=push-session' },
    payload: { endpoint: 'https://fcm.googleapis.com/fcm/send/device' }
  });
  assert.equal(removed.statusCode, 200);
  assert.deepEqual(removals[0], { userId: 'user-1', endpoint: 'https://fcm.googleapis.com/fcm/send/device' });

  for (const endpoint of ['https://127.0.0.1/private', 'https://fcm.googleapis.com.evil.example/device']) {
    const rejected = await app.inject({
      method: 'POST',
      url: '/api/push/subscriptions',
      headers: { cookie: 'vr_session=push-session' },
      payload: { subscription: { endpoint, keys: { p256dh: 'key', auth: 'auth' } } }
    });
    assert.equal(rejected.statusCode, 400);
  }

  const subscribe = (index: number) =>
    app.inject({
      method: 'POST',
      url: '/api/push/subscriptions',
      headers: { cookie: 'vr_session=push-rate-session' },
      payload: {
        subscription: {
          endpoint: `https://fcm.googleapis.com/fcm/send/rate-${index}`,
          keys: { p256dh: 'key', auth: 'auth' }
        }
      }
    });
  for (let index = 0; index < 20; index += 1) await subscribe(index);
  const limited = await subscribe(20);
  assert.equal(limited.statusCode, 429);
  assert.equal(limited.headers['retry-after'], '60');
});

test('api metrics expose prometheus counters and runtime gauges', async (t) => {
  resetMetricsForTest();
  const app = createApiApp({ store: createFakeStore() });
  t.after(() => app.close());

  const health = await app.inject({ method: 'GET', url: '/api/healthz' });
  assert.equal(health.statusCode, 200);

  const metrics = await app.inject({ method: 'GET', url: '/api/metrics' });
  assert.equal(metrics.statusCode, 200);
  assert.match(String(metrics.headers['content-type']), /text\/plain/);
  assert.match(metrics.body, /# TYPE voice_room_api_http_requests_total counter/);
  assert.ok(
    metrics.body.includes('voice_room_api_http_requests_total{method="GET",route="/api/healthz",status="200"} 1')
  );
  assert.match(metrics.body, /voice_room_api_ws_connections 0/);
  assert.match(metrics.body, /voice_room_api_ws_guest_connections 0/);
  assert.match(metrics.body, /voice_room_api_presence_rooms 0/);
  assert.match(metrics.body, /voice_room_api_pg_pool_errors_total 0/);
});

test('auth session store failures return 5xx instead of anonymous auth state', async (t) => {
  const app = createApiApp({
    store: createFakeStore(),
    users: {
      async getSessionUser() {
        throw new Error('session store unavailable');
      }
    }
  });
  t.after(() => app.close());

  const response = await app.inject({
    method: 'GET',
    url: '/api/auth/me',
    headers: { cookie: 'vr_session=test-token' }
  });

  assert.equal(response.statusCode, 500);
  assert.equal(checked(Failure, response.json()).error, 'Internal server error');
});

test('logout session store failures return 5xx instead of false success', async (t) => {
  const app = createApiApp({
    store: createFakeStore(),
    users: {
      async deleteSession() {
        throw new Error('session delete unavailable');
      }
    }
  });
  t.after(() => app.close());

  const response = await app.inject({
    method: 'POST',
    url: '/api/auth/logout',
    headers: { cookie: 'vr_session=test-token' }
  });

  assert.equal(response.statusCode, 500);
  assert.equal(checked(Failure, response.json()).error, 'Internal server error');
});

test('cookie-authenticated writes reject cross-origin browser requests', async (t) => {
  let deleted = false;
  const app = createApiApp({
    store: createFakeStore(),
    users: {
      async deleteSession() {
        deleted = true;
        return true;
      }
    }
  });
  t.after(() => app.close());

  const response = await app.inject({
    method: 'POST',
    url: '/api/auth/logout',
    headers: {
      cookie: 'vr_session=test-token',
      host: 'voice.local',
      origin: 'https://evil.local'
    }
  });

  assert.equal(response.statusCode, 403);
  assert.equal(checked(Failure, response.json()).error, 'Cross-origin request rejected');
  assert.equal(deleted, false);

  const sameOrigin = await app.inject({
    method: 'POST',
    url: '/api/auth/logout',
    headers: {
      cookie: 'vr_session=test-token',
      host: 'voice.local',
      origin: 'http://voice.local'
    }
  });

  assert.equal(sameOrigin.statusCode, 200);
  assert.equal(deleted, true);
});

test('moderation routes require the owner of a static room', async (t) => {
  const userId = '11111111-1111-4111-8111-111111111111';
  const users = {
    async getSessionUser() {
      return { user: { id: userId } };
    }
  };
  const baseStore = createFakeStore();
  const request = (url: string) => ({
    method: 'POST' as const,
    url,
    headers: { cookie: 'vr_session=session-token', host: 'voice.local', origin: 'http://voice.local' },
    payload: { peerId: 'peer-12345678' }
  });

  const nonOwnerApp = createApiApp({
    users,
    store: {
      ...baseStore,
      async getRoom() {
        return { id: 'room-1', isStatic: true, ownerId: 'other-user', peers: new Map<string, unknown>() };
      }
    }
  });
  t.after(() => nonOwnerApp.close());
  assert.equal((await nonOwnerApp.inject(request('/api/rooms/room-1/kick'))).statusCode, 403);

  const temporaryApp = createApiApp({
    users,
    store: {
      ...baseStore,
      async getRoom() {
        return { id: 'room-2', isStatic: false, ownerId: userId, peers: new Map<string, unknown>() };
      }
    }
  });
  t.after(() => temporaryApp.close());
  assert.equal((await temporaryApp.inject(request('/api/rooms/room-2/ban'))).statusCode, 403);
});

test('message edit routes reuse send validation and never grant room owners an author override', async (t) => {
  const ownerId = '11111111-1111-4111-8111-111111111111';
  const authorId = '22222222-2222-4222-8222-222222222222';
  const peerId = '33333333-3333-4333-8333-333333333333';
  const roomId = 'room-edit1';
  let roomEdit: unknown = null;
  let dmEdit: unknown = null;
  let bannedUserId: string | null = null;
  const roomMessage = {
    authorUserId: authorId,
    avatarColorKey: 'blurple',
    createdAt: 100,
    editedAt: null,
    expiresAt: 10_000,
    id: 'room-message-1',
    name: 'Author',
    peerId: `auth-${authorId}`,
    roomId,
    text: 'before'
  };
  const store: RoomStoreFake = {
    ...createFakeStore(),
    async findActiveRoomBan(input) {
      return input?.userId === bannedUserId ? { id: 'ban-1' } : null;
    },
    async getRoom() {
      return { id: roomId, isStatic: true, ownerId, peers: new Map<string, unknown>() };
    },
    async getMessage() {
      return roomMessage;
    },
    async editMessage(nextRoomId, messageId, text) {
      roomEdit = { roomId: nextRoomId, messageId, text };
      return { ...roomMessage, text, editedAt: 200 };
    }
  };
  const friends: NonNullable<StoreOverrides['friends']> = {
    async getMessage() {
      return { id: 'dm-message-1', senderId: authorId, recipientId: peerId, body: 'before' };
    },
    async editMessage(input) {
      const { authorize, ...edit } = input;
      dmEdit = { ...edit, authorized: typeof authorize === 'function' };
      return {
        id: input.messageId,
        senderId: input.senderId,
        recipientId: input.recipientId,
        body: input.body,
        createdAt: 100,
        editedAt: 200,
        readAt: null,
        invite: null
      };
    }
  };
  const app = createApiApp({
    store,
    friends,
    users: {
      async getSessionUser(token) {
        if (token === 'owner-session') return { user: { id: ownerId } };
        if (token === 'author-session') return { user: { id: authorId } };
        return null;
      }
    }
  });
  t.after(() => app.close());

  const request = (url: string, cookie: string, payload: Record<string, unknown> = { text: ' updated \n\n\n line ' }) =>
    app.inject({
      method: 'PATCH',
      url,
      headers: { cookie: `vr_session=${cookie}`, host: 'voice.local', origin: 'http://voice.local' },
      payload
    });

  const ownerRoomEdit = await request(`/api/rooms/${roomId}/chat/room-message-1`, 'owner-session');
  assert.equal(ownerRoomEdit.statusCode, 403);
  assert.equal(roomEdit, null);

  const authorRoomEdit = await request(`/api/rooms/${roomId}/chat/room-message-1`, 'author-session', {
    peerId: `auth-${authorId}`,
    text: ' updated \n\n\n line '
  });
  assert.equal(authorRoomEdit.statusCode, 200);
  assert.deepEqual(roomEdit, { roomId, messageId: 'room-message-1', text: ' updated \n\n\n line ' });
  const authorRoomEdited = checked(RoomMessageAnswer, authorRoomEdit.json());
  assert.equal(authorRoomEdited.message.editedAt, 200);
  assert.equal(authorRoomEdited.message.authorUserId, authorId);

  bannedUserId = authorId;
  roomEdit = null;
  const bannedRoomEdit = await request(`/api/rooms/${roomId}/chat/room-message-1`, 'author-session');
  assert.equal(bannedRoomEdit.statusCode, 403);
  assert.equal(checked(Failure, bannedRoomEdit.json()).code, 'room_banned');
  assert.equal(roomEdit, null);
  bannedUserId = null;

  const forbiddenDmEdit = await request(`/api/dm/${peerId}/messages/dm-message-1`, 'owner-session');
  assert.equal(forbiddenDmEdit.statusCode, 403);
  assert.equal(dmEdit, null);

  const authorDmEdit = await request(`/api/dm/${peerId}/messages/dm-message-1`, 'author-session');
  assert.equal(authorDmEdit.statusCode, 200);
  assert.deepEqual(dmEdit, {
    messageId: 'dm-message-1',
    senderId: authorId,
    recipientId: peerId,
    body: ' updated \n\n\n line ',
    authorized: true
  });
  assert.equal(checked(DirectMessageAnswer, authorDmEdit.json()).message.editedAt, 200);
});

test('friend request route accepts account user id targets', async (t) => {
  let requestInput: unknown = null;
  const app = createApiApp({
    store: createFakeStore(),
    users: {
      async getSessionUser(token) {
        assert.equal(token, 'session-token');
        return { user: { id: '11111111-1111-4111-8111-111111111111' } };
      }
    },
    friends: {
      async sendRequest(input) {
        requestInput = input;
        return {
          status: 'sent',
          requestId: 'request-1',
          user: {
            avatarAccent: null,
            avatarColorKey: 'rose',
            avatarUrl: null,
            createdAt: Date.now(),
            displayName: 'Bob',
            doNotDisturb: false,
            id: input.addresseeUserId,
            login: 'bob',
            presenceStatus: 'online'
          }
        };
      }
    }
  });
  t.after(() => app.close());

  const response = await app.inject({
    method: 'POST',
    url: '/api/friends/requests',
    headers: {
      cookie: 'vr_session=session-token',
      host: 'voice.local',
      origin: 'http://voice.local'
    },
    payload: { userId: '22222222-2222-4222-8222-222222222222' }
  });

  assert.equal(response.statusCode, 201);
  assert.equal(checked(FriendRequestSent, response.json()).status, 'sent');
  assert.deepEqual(requestInput, {
    requesterId: '11111111-1111-4111-8111-111111111111',
    addresseeLogin: '',
    addresseeUserId: '22222222-2222-4222-8222-222222222222'
  });
});

test('notification preference routes require auth and expose defaults', async (t) => {
  const app = createApiApp({
    store: createFakeStore(),
    users: {
      async getSessionUser(token) {
        assert.equal(token, 'session-token');
        return { user: { id: '11111111-1111-4111-8111-111111111111' } };
      }
    },
    notifications: {
      async getPreferences(userId) {
        assert.equal(userId, '11111111-1111-4111-8111-111111111111');
        return notificationPreferences();
      }
    }
  });
  t.after(() => app.close());

  const unauthenticated = await app.inject({ method: 'GET', url: '/api/notifications/preferences' });
  assert.equal(unauthenticated.statusCode, 401);

  const response = await app.inject({
    method: 'GET',
    url: '/api/notifications/preferences',
    headers: { cookie: 'vr_session=session-token' }
  });
  assert.equal(response.statusCode, 200);
  assert.deepEqual(checked(Preferences, response.json()).preferences, notificationPreferences());
});

test('notification mute and privacy routes call notification store and map statuses', async (t) => {
  const calls: unknown[] = [];
  const preferences = notificationPreferences({
    doNotDisturb: true,
    mutedPeerIds: ['22222222-2222-4222-8222-222222222222'],
    mutedRoomIds: ['saved-room'],
    presenceStatus: 'dnd',
    privateNotifications: true
  });
  const app = createApiApp({
    store: createFakeStore(),
    users: {
      async getSessionUser() {
        return { user: { id: '11111111-1111-4111-8111-111111111111' } };
      }
    },
    notifications: {
      async setDmMute(input) {
        calls.push(['dm', input]);
        return { status: input.muted ? 'muted' : 'unmuted', preferences };
      },
      async setRoomMute(input) {
        calls.push(['room', input]);
        return { status: input.muted ? 'muted' : 'unmuted', preferences };
      },
      async setPrivateNotifications(input) {
        calls.push(['privacy', input]);
        return { status: 'updated', preferences };
      },
      async setDoNotDisturb(input) {
        calls.push(['dnd', input]);
        return { status: 'updated', preferences };
      }
    }
  });
  t.after(() => app.close());

  const dm = await app.inject({
    method: 'PUT',
    url: '/api/notifications/dm/22222222-2222-4222-8222-222222222222/mute',
    headers: {
      cookie: 'vr_session=session-token',
      host: 'voice.local',
      origin: 'http://voice.local'
    },
    payload: { muted: true }
  });
  assert.equal(dm.statusCode, 200);
  assert.equal(checked(Muted, dm.json()).muted, true);
  assert.deepEqual(calls[0], [
    'dm',
    {
      userId: '11111111-1111-4111-8111-111111111111',
      peerUserId: '22222222-2222-4222-8222-222222222222',
      muted: true
    }
  ]);

  const room = await app.inject({
    method: 'PUT',
    url: '/api/notifications/room/saved-room/mute',
    headers: {
      cookie: 'vr_session=session-token',
      host: 'voice.local',
      origin: 'http://voice.local'
    },
    payload: { muted: true }
  });
  assert.equal(room.statusCode, 200);
  assert.deepEqual(calls[1], [
    'room',
    {
      userId: '11111111-1111-4111-8111-111111111111',
      roomId: 'saved-room',
      muted: true
    }
  ]);

  const privacy = await app.inject({
    method: 'PUT',
    url: '/api/notifications/privacy',
    headers: {
      cookie: 'vr_session=session-token',
      host: 'voice.local',
      origin: 'http://voice.local'
    },
    payload: { privateNotifications: true }
  });
  assert.equal(privacy.statusCode, 200);
  assert.equal(checked(Preferences, privacy.json()).preferences.privateNotifications, true);
  assert.deepEqual(calls[2], [
    'privacy',
    {
      userId: '11111111-1111-4111-8111-111111111111',
      privateNotifications: true
    }
  ]);

  const dnd = await app.inject({
    method: 'POST',
    url: '/api/notifications/settings',
    headers: {
      cookie: 'vr_session=session-token',
      host: 'voice.local',
      origin: 'http://voice.local'
    },
    payload: { dnd: true }
  });
  assert.equal(dnd.statusCode, 200);
  assert.equal(checked(Preferences, dnd.json()).preferences.doNotDisturb, true);
  assert.deepEqual(calls[3], [
    'dnd',
    {
      userId: '11111111-1111-4111-8111-111111111111',
      doNotDisturb: true
    }
  ]);
});

test('presence status route requires auth, validates canonical values, and syncs DND', async (t) => {
  const calls: unknown[] = [];
  const currentUserId = '11111111-1111-4111-8111-111111111111';
  const app = createApiApp({
    store: createFakeStore(),
    users: {
      async getSessionUser(token) {
        if (token !== 'session-token') return null;
        return {
          user: {
            id: currentUserId,
            login: 'alice',
            presenceStatus: 'online',
            doNotDisturb: false
          }
        };
      }
    },
    friends: {
      async getFriendIds(userId) {
        assert.equal(userId, currentUserId);
        return [];
      }
    },
    notifications: {
      // The route hands over only a status it has validated.
      async setPresenceStatus(input: { userId: string; presenceStatus: PresenceStatus; automatic?: unknown }) {
        calls.push(input);
        return {
          status: 'updated',
          preferences: notificationPreferences({
            doNotDisturb: input.presenceStatus === 'dnd',
            presenceStatus: input.presenceStatus,
            presenceStatusAutomatic: Boolean(input.automatic && input.presenceStatus === 'away')
          })
        };
      }
    }
  });
  t.after(() => app.close());

  const unauthenticated = await app.inject({
    method: 'POST',
    url: '/api/presence/status',
    payload: { status: 'away' }
  });
  assert.equal(unauthenticated.statusCode, 401);

  const headers = {
    cookie: 'vr_session=session-token',
    host: 'voice.local',
    origin: 'http://voice.local'
  };
  for (const status of ['online', 'away', 'dnd', 'offline']) {
    const response = await app.inject({
      method: 'POST',
      url: '/api/presence/status',
      headers,
      payload: { status }
    });
    assert.equal(response.statusCode, 200);
    const { preferences } = checked(Preferences, response.json());
    assert.equal(preferences.presenceStatus, status);
    assert.equal(preferences.doNotDisturb, status === 'dnd');
  }
  assert.deepEqual(
    calls,
    ['online', 'away', 'dnd', 'offline'].map((presenceStatus) => ({
      automatic: false,
      userId: currentUserId,
      presenceStatus
    }))
  );

  const automaticAway = await app.inject({
    method: 'POST',
    url: '/api/presence/status',
    headers,
    payload: { status: 'away', automatic: true }
  });
  assert.equal(automaticAway.statusCode, 200);
  const automaticPreferences = checked(Preferences, automaticAway.json()).preferences;
  assert.equal(automaticPreferences.presenceStatus, 'away');
  assert.equal(automaticPreferences.presenceStatusAutomatic, true);
  assert.deepEqual(calls.at(-1), {
    automatic: true,
    userId: currentUserId,
    presenceStatus: 'away'
  });

  for (const [payload, error] of [
    [{}, 'status must be one of: online, away, dnd, offline'],
    [{ status: 'busy' }, 'status must be one of: online, away, dnd, offline'],
    [{ status: ' online ' }, 'status must be one of: online, away, dnd, offline'],
    [{ status: null }, 'status must be one of: online, away, dnd, offline'],
    [{ status: 'away', automatic: 'yes' }, 'automatic must be a boolean'],
    [{ status: 'dnd', automatic: true }, 'automatic presence can only transition between online and away']
  ] satisfies Array<[object, string]>) {
    const response = await app.inject({
      method: 'POST',
      url: '/api/presence/status',
      headers,
      payload
    });
    assert.equal(response.statusCode, 400);
    assert.deepEqual(response.json(), { ok: false, error, code: 'invalid_request' });
  }
  assert.equal(calls.length, 5);
});

test('notification mutation routes reject invalid booleans and targets before store calls', async (t) => {
  const calls: unknown[] = [];
  const currentUserId = '11111111-1111-4111-8111-111111111111';
  const headers = {
    cookie: 'vr_session=session-token',
    host: 'voice.local',
    origin: 'http://voice.local'
  };
  const app = createApiApp({
    store: createFakeStore(),
    users: {
      async getSessionUser() {
        return { user: { id: currentUserId } };
      }
    },
    notifications: {
      async setDmMute(input) {
        calls.push(['dm', input]);
        return { status: 'muted', preferences: notificationPreferences() };
      },
      async setRoomMute(input) {
        calls.push(['room', input]);
        return { status: 'muted', preferences: notificationPreferences() };
      },
      async setPrivateNotifications(input) {
        calls.push(['privacy', input]);
        return { status: 'updated', preferences: notificationPreferences() };
      },
      async setDoNotDisturb(input) {
        calls.push(['dnd', input]);
        return {
          status: 'updated',
          preferences: notificationPreferences()
        };
      }
    }
  });
  t.after(() => app.close());

  const invalidDmPayloads = [{}, { muted: 'true' }, { muted: 1 }];
  for (const payload of invalidDmPayloads) {
    const response = await app.inject({
      method: 'PUT',
      url: '/api/notifications/dm/22222222-2222-4222-8222-222222222222/mute',
      headers,
      payload
    });
    assert.equal(response.statusCode, 400);
    assert.deepEqual(response.json(), { ok: false, error: 'muted must be a boolean', code: 'invalid_request' });
  }

  const dmSelf = await app.inject({
    method: 'PUT',
    url: `/api/notifications/dm/${currentUserId}/mute`,
    headers,
    payload: { muted: true }
  });
  assert.equal(dmSelf.statusCode, 400);
  assert.equal(checked(Failure, dmSelf.json()).ok, false);

  const invalidPeer = await app.inject({
    method: 'PUT',
    url: '/api/notifications/dm/not-a-user-id/mute',
    headers,
    payload: { muted: true }
  });
  assert.equal(invalidPeer.statusCode, 404);
  assert.equal(checked(Failure, invalidPeer.json()).ok, false);

  const invalidRoomPayload = await app.inject({
    method: 'PUT',
    url: '/api/notifications/room/saved-room/mute',
    headers,
    payload: { muted: 'true' }
  });
  assert.equal(invalidRoomPayload.statusCode, 400);
  assert.deepEqual(invalidRoomPayload.json(), { ok: false, error: 'muted must be a boolean', code: 'invalid_request' });

  const invalidRoom = await app.inject({
    method: 'PUT',
    url: '/api/notifications/room/not%20a%20room/mute',
    headers,
    payload: { muted: true }
  });
  assert.equal(invalidRoom.statusCode, 404);
  assert.equal(checked(Failure, invalidRoom.json()).ok, false);

  const invalidPrivacy = await app.inject({
    method: 'PUT',
    url: '/api/notifications/privacy',
    headers,
    payload: {}
  });
  assert.equal(invalidPrivacy.statusCode, 400);
  assert.deepEqual(invalidPrivacy.json(), {
    ok: false,
    error: 'privateNotifications must be a boolean',
    code: 'invalid_request'
  });

  const invalidDnd = await app.inject({
    method: 'POST',
    url: '/api/notifications/settings',
    headers,
    payload: { dnd: 'true' }
  });
  assert.equal(invalidDnd.statusCode, 400);
  assert.deepEqual(invalidDnd.json(), { ok: false, error: 'dnd must be a boolean', code: 'invalid_request' });

  assert.deepEqual(calls, []);
});

test('livekit token uses authenticated user avatar color for room peer identity', async (t) => {
  const previous = {
    url: process.env.LIVEKIT_URL,
    key: process.env.LIVEKIT_API_KEY,
    secret: process.env.LIVEKIT_API_SECRET
  };
  process.env.LIVEKIT_URL = 'ws://127.0.0.1:7880';
  process.env.LIVEKIT_API_KEY = 'devkey';
  process.env.LIVEKIT_API_SECRET = 'devsecretdevsecretdevsecret';

  const store = withRosterPeer(createFakeStore(), {
    id: 'peer0001',
    accountUserId: 'user-1',
    transport: { id: 'peer-transport', connection: fake<WsConnection>({ closed: false, userId: 'user-1' }) },
    sessionToken: 'goodtoken123456789012345678901234'
  });
  const seen: { identity: Parameters<NonNullable<RoomStoreFake['getOrCreatePeerIdentity']>>[0] | null } = {
    identity: null
  };
  store.getOrCreatePeerIdentity = async (input) => {
    seen.identity = input;
    return { identity: { avatarColorKey: input.avatarColorKey, peerId: input.peerId }, status: 'created' };
  };

  const app = createApiApp({
    store,
    liveKitCredentials: {
      async issueAdmission() {
        return {
          status: 'issued',
          admission: {
            gateCredentialId: 'cred-1',
            room: 'voice-room-test',
            token: 'jwt',
            ttlSeconds: 60,
            url: 'ws://gate.test/rtc'
          }
        };
      }
    },
    membershipServicesOverride: {
      service: {
        async persistSuccessfulAdmission() {
          return { created: false, status: 'active' };
        }
      }
    },
    users: {
      async getSessionUser(token) {
        assert.equal(token, 'session-token');
        return { user: { id: 'user-1', avatarColorKey: 'green' } };
      }
    }
  });
  t.after(async () => {
    await app.close();
    if (previous.url === undefined) delete process.env.LIVEKIT_URL;
    else process.env.LIVEKIT_URL = previous.url;
    if (previous.key === undefined) delete process.env.LIVEKIT_API_KEY;
    else process.env.LIVEKIT_API_KEY = previous.key;
    if (previous.secret === undefined) delete process.env.LIVEKIT_API_SECRET;
    else process.env.LIVEKIT_API_SECRET = previous.secret;
  });

  const room = await app.inject({ method: 'POST', url: '/api/rooms', payload: { isStatic: false } });
  assert.equal(room.statusCode, 201);

  const response = await app.inject({
    method: 'POST',
    url: '/api/livekit-token',
    headers: { cookie: 'vr_session=session-token' },
    payload: {
      name: 'вовощ',
      peerId: 'peer0001',
      roomId: checked(RoomCreated, room.json()).roomId,
      sessionToken: 'goodtoken123456789012345678901234'
    }
  });

  assert.equal(response.statusCode, 200);
  assert.equal(seen.identity?.avatarColorKey, 'green');
});

test('livekit token validates persisted anonymous peer identity before issuing voice access', async (t) => {
  const previous = {
    url: process.env.LIVEKIT_URL,
    key: process.env.LIVEKIT_API_KEY,
    secret: process.env.LIVEKIT_API_SECRET
  };
  process.env.LIVEKIT_URL = 'ws://127.0.0.1:7880';
  process.env.LIVEKIT_API_KEY = 'devkey';
  process.env.LIVEKIT_API_SECRET = 'devsecretdevsecretdevsecret';

  let identityLookups = 0;
  let admissions = 0;
  const store = createFakeStore();
  store.getOrCreatePeerIdentity = async ({ peerId, sessionToken }) => {
    identityLookups++;
    assert.equal(sessionToken, 'badtoken123456789012345678901234');
    return { identity: { id: 'guest-identity', peerId, avatarColorKey: 'blurple' }, status: 'token_mismatch' };
  };
  const app = createApiApp({
    // The roster knows the peer with this token; the persisted identity says
    // the token is not the one it was first bound to.
    store: withRosterPeer(store, {
      id: 'peer0001',
      accountUserId: null,
      gateGuestPrincipalId: 'guest-identity',
      transport: { id: 'guest-transport', connection: fake<WsConnection>({ closed: false, userId: null }) },
      sessionToken: 'badtoken123456789012345678901234'
    }),
    liveKitCredentials: {
      async issueAdmission() {
        admissions++;
        return {
          status: 'issued',
          admission: {
            gateCredentialId: 'cred-1',
            room: 'voice-room-test',
            token: 'jwt',
            ttlSeconds: 60,
            url: 'ws://gate.test/rtc'
          }
        };
      }
    }
  });
  t.after(async () => {
    await app.close();
    if (previous.url === undefined) delete process.env.LIVEKIT_URL;
    else process.env.LIVEKIT_URL = previous.url;
    if (previous.key === undefined) delete process.env.LIVEKIT_API_KEY;
    else process.env.LIVEKIT_API_KEY = previous.key;
    if (previous.secret === undefined) delete process.env.LIVEKIT_API_SECRET;
    else process.env.LIVEKIT_API_SECRET = previous.secret;
  });

  const room = await app.inject({ method: 'POST', url: '/api/rooms', payload: { isStatic: false } });
  assert.equal(room.statusCode, 201);

  const response = await app.inject({
    method: 'POST',
    url: '/api/livekit-token',
    payload: {
      name: 'Mallory',
      peerId: 'peer0001',
      roomId: checked(RoomCreated, room.json()).roomId,
      sessionToken: 'badtoken123456789012345678901234'
    }
  });

  assert.equal(response.statusCode, 403);
  assert.equal(identityLookups, 1);
  assert.equal(admissions, 0);
  assert.match(checked(Failure, response.json()).error, /недействительна/i);
});
