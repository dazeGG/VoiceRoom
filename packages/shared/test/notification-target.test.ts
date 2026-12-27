import assert from 'node:assert/strict';
import test from 'node:test';

import { buildNativePushData } from '../src/native-push.ts';
import { callNotificationRoute, notificationRoute } from '../src/notifications.ts';
import {
  NOTIFICATION_OPEN,
  notificationTargetFromPush,
  parseNotificationTarget,
  peerFromCallLookup,
  readNotificationOpen
} from '../src/notification-target.ts';

const ORIGIN = 'https://voiceroom.ru';
const CALL = '5acc9260-4005-4551-84ef-006e7d7f848b';
const OTHER_CALL = '6acc9260-4005-4551-84ef-006e7d7f848b';

test('home, a direct message, a room, a room message and a private call are the click targets', () => {
  assert.deepEqual(parseNotificationTarget('', ORIGIN), { kind: 'home' });
  assert.deepEqual(parseNotificationTarget('/app', ORIGIN), { kind: 'home' });
  assert.deepEqual(parseNotificationTarget('/?dm=ada', ORIGIN), { kind: 'dm', peerId: 'ada' });
  assert.deepEqual(parseNotificationTarget('/r/abc123', ORIGIN), { kind: 'room', roomId: 'abc123' });
  assert.deepEqual(parseNotificationTarget('/r/abc123/', ORIGIN), { kind: 'room', roomId: 'abc123' });
  assert.deepEqual(parseNotificationTarget('/r/abc123#ignored', ORIGIN), { kind: 'room', roomId: 'abc123' });
  assert.deepEqual(parseNotificationTarget('/app?room=abc123&message=m1', ORIGIN), {
    kind: 'room-message',
    roomId: 'abc123',
    messageId: 'm1'
  });
  assert.deepEqual(parseNotificationTarget(`/?call=${CALL}`, ORIGIN), { kind: 'private-call', callId: CALL });
  assert.deepEqual(parseNotificationTarget('/app?dm=ada#ignored', ORIGIN), { kind: 'dm', peerId: 'ada' });
});

test('a foreign, malformed or over-specified address is home', () => {
  assert.deepEqual(parseNotificationTarget('https://evil.example/phish', ORIGIN), { kind: 'home' });
  assert.deepEqual(parseNotificationTarget('/r/r1', ORIGIN), { kind: 'home' });
  assert.deepEqual(parseNotificationTarget('/r/abc123?next=1', ORIGIN), { kind: 'home' });
  assert.deepEqual(parseNotificationTarget('/r/abc123/extra', ORIGIN), { kind: 'home' });
  assert.deepEqual(parseNotificationTarget('/login', ORIGIN), { kind: 'home' });
  assert.deepEqual(parseNotificationTarget('/?room=r1&message=m1', ORIGIN), { kind: 'home' });
  assert.deepEqual(parseNotificationTarget('/?dm=ada&next=/admin', ORIGIN), { kind: 'home' });
  assert.deepEqual(parseNotificationTarget('/?dm=', ORIGIN), { kind: 'home' });
  assert.deepEqual(parseNotificationTarget('/?call=not-a-uuid', ORIGIN), { kind: 'home' });
  assert.deepEqual(parseNotificationTarget('/?message=m1', ORIGIN), { kind: 'home' });
});

test('a call push never opens a room, and a mismatched call id is home', () => {
  const call = {
    contractVersion: 1 as const,
    type: 'call.incoming' as const,
    callId: CALL,
    attempt: 1,
    revision: 1,
    expiresAt: 1,
    tag: `call:${CALL}:1`,
    dedupeKey: 'k',
    url: `/?call=${CALL}`
  };
  assert.deepEqual(notificationTargetFromPush(call, ORIGIN), { kind: 'private-call', callId: CALL });
  assert.deepEqual(notificationTargetFromPush({ ...call, url: '/?dm=ada' }, ORIGIN), { kind: 'dm', peerId: 'ada' });
  assert.deepEqual(notificationTargetFromPush({ ...call, url: '/?room=abc123&message=m1' }, ORIGIN), { kind: 'home' });
  assert.deepEqual(notificationTargetFromPush({ ...call, url: `/?call=${OTHER_CALL}` }, ORIGIN), { kind: 'home' });
  assert.deepEqual(notificationTargetFromPush({ ...call, url: '/r/private-room' }, ORIGIN), { kind: 'home' });
  assert.deepEqual(notificationTargetFromPush({ url: '/?room=abc123&message=m1' }, ORIGIN), {
    kind: 'room-message',
    roomId: 'abc123',
    messageId: 'm1'
  });
});

test('a page only accepts a well-formed target message', () => {
  assert.equal(readNotificationOpen({ type: 'nope' }), null);
  assert.equal(
    readNotificationOpen({ type: NOTIFICATION_OPEN, requestId: 'ok', target: { kind: 'dm', peerId: '../x' } }),
    null
  );
  assert.equal(readNotificationOpen({ type: NOTIFICATION_OPEN, requestId: '', target: { kind: 'home' } }), null);
  assert.equal(
    readNotificationOpen({ type: NOTIFICATION_OPEN, requestId: 'ok', target: { kind: 'room', roomId: 'r1' } }),
    null
  );
  assert.deepEqual(readNotificationOpen({ type: NOTIFICATION_OPEN, requestId: 'ok', target: { kind: 'home' } }), {
    type: NOTIFICATION_OPEN,
    requestId: 'ok',
    target: { kind: 'home' }
  });
  assert.deepEqual(
    readNotificationOpen({ type: NOTIFICATION_OPEN, requestId: 'ok', target: { kind: 'room', roomId: 'abc123' } }),
    { type: NOTIFICATION_OPEN, requestId: 'ok', target: { kind: 'room', roomId: 'abc123' } }
  );
});

test('the url strings the API push builders send map to those targets', () => {
  const roomId = 'abc123';
  const senderId = 'ada';
  const messageId = 'm1';
  // account.service.ts account.login, friends.service.ts friend.request and friend.accepted, call-push call.state
  const home = '/';
  // notification-dispatch.ts dm.message, including a room-invite DM and a support or staff message delivered as a DM
  const dm = `/?dm=${encodeURIComponent(senderId)}`;
  // ring.service.ts web push and native push
  const ring = `/r/${encodeURIComponent(roomId)}`;
  // ring.service.ts terminal ring.state
  const ended = '';
  // notification.service.ts buildProviderPayload
  const mention = notificationRoute({ roomId, sourceMessageId: messageId });
  // call-push.service.ts: a private notification omits the peer, a normal one names them
  const privateCall = callNotificationRoute(CALL);
  const friendCall = callNotificationRoute(CALL, senderId);

  assert.deepEqual(parseNotificationTarget(home, ORIGIN), { kind: 'home' });
  assert.deepEqual(parseNotificationTarget(dm, ORIGIN), { kind: 'dm', peerId: senderId });
  assert.deepEqual(parseNotificationTarget(ring, ORIGIN), { kind: 'room', roomId });
  assert.deepEqual(parseNotificationTarget(ended, ORIGIN), { kind: 'home' });
  assert.deepEqual(parseNotificationTarget(mention, ORIGIN), { kind: 'room-message', roomId, messageId });
  assert.deepEqual(parseNotificationTarget(privateCall, ORIGIN), { kind: 'private-call', callId: CALL });
  assert.deepEqual(parseNotificationTarget(friendCall, ORIGIN), { kind: 'dm', peerId: senderId });
  assert.deepEqual(parseNotificationTarget('/nope', ORIGIN), { kind: 'home' });

  const nativeRing = buildNativePushData({ type: 'ring', url: ring, dedupeKey: 'ring:1' });
  assert.equal(nativeRing.url, ring);
  assert.deepEqual(notificationTargetFromPush({ type: 'ring', url: nativeRing.url }, ORIGIN), {
    kind: 'room',
    roomId
  });
  const nativeEnded = buildNativePushData({ type: 'ring.state', url: ended, dedupeKey: 'ring:ended' });
  assert.deepEqual(notificationTargetFromPush({ type: 'ring.state', url: nativeEnded.url }, ORIGIN), { kind: 'home' });
  // A call payload is only a call when it matches CallPushPayload. Its url, even a room path, stays home.
  assert.deepEqual(
    notificationTargetFromPush(
      {
        contractVersion: 1,
        type: 'call.incoming',
        callId: CALL,
        attempt: 1,
        revision: 1,
        expiresAt: 1,
        tag: `call:${CALL}:1`,
        dedupeKey: 'k',
        url: ring
      },
      ORIGIN
    ),
    { kind: 'home' }
  );
});

test('a private-call lookup answer is a user id or nothing', () => {
  assert.equal(peerFromCallLookup({ ok: true, peerUserId: 'ada' }), 'ada');
  assert.equal(peerFromCallLookup({ ok: false, peerUserId: 'ada' }), '');
  assert.equal(peerFromCallLookup({ ok: true, peerUserId: '' }), '');
  assert.equal(peerFromCallLookup({ ok: true, peerUserId: '../ada' }), '');
  assert.equal(peerFromCallLookup(null), '');
});
