// The person a Web Push is about: a bad value costs the notification its icon,
// never the notification itself.

import assert from 'node:assert/strict';
import test from 'node:test';

import { localizeNotificationPayload } from '../src/notification-text.ts';
import { callPushTag, parseCallPushPayload, parsePushPayload, parsePushSender } from '../src/notifications.ts';

const AVATAR = '/api/avatars/av_11111111-1111-4111-8111-111111111111_0a1b2c3d.webp';
const SENDER = { name: 'Ада', colorKey: 'teal', avatarUrl: AVATAR };
const callId = '5acc9260-4005-4551-84ef-006e7d7f848b';
const CALL = {
  contractVersion: 1,
  type: 'call.incoming',
  callId,
  attempt: 1,
  revision: 1,
  expiresAt: 1_800_000_000_000,
  tag: callPushTag(callId, 1),
  dedupeKey: 'key',
  url: '/?dm=ada'
};

test('a sender with a photo or without one is read from message and call pushes', () => {
  for (const sender of [SENDER, { ...SENDER, avatarUrl: null }]) {
    assert.deepEqual(parsePushPayload({ title: 'Ада', sender }).sender, sender);
    assert.deepEqual(parseCallPushPayload({ ...CALL, sender })?.sender, sender);
    assert.deepEqual(parsePushPayload({ ...CALL, sender }).sender, sender);
  }
});

test('a push without a sender parses as before', () => {
  assert.equal('sender' in parsePushPayload({ title: 'Ада' }), false);
  const call = parseCallPushPayload(CALL);
  assert.ok(call);
  assert.equal('sender' in call, false);
});

test('only an avatar path of this site is accepted; anything else leaves the letter circle', () => {
  for (const avatarUrl of [
    'https://evil.example/a.webp',
    '//evil.example/api/avatars/a.webp',
    '/api/avatars/../auth/logout',
    '/api/avatars/%2e%2e',
    '/api/avatars/a.webp?next=https://evil.example',
    '/api/avatars/nested/a.webp',
    '/api/rooms/a.webp',
    'data:image/png;base64,AAAA',
    `/api/avatars/${'a'.repeat(200)}`,
    42
  ]) {
    assert.deepEqual(parsePushSender({ ...SENDER, avatarUrl }), { ...SENDER, avatarUrl: null }, String(avatarUrl));
  }
});

test('a malformed sender is dropped and the notification stays', () => {
  for (const sender of [null, 'Ада', [], {}, { name: 5, colorKey: 'teal' }]) {
    const message = parsePushPayload({ title: 'Ада', sender });
    assert.equal(message.title, 'Ада');
    assert.equal('sender' in message, false);
    const call = parseCallPushPayload({ ...CALL, sender });
    assert.ok(call);
    assert.equal('sender' in call, false);
  }
});

test('an unknown colour falls back, and a long name is cut between characters', () => {
  assert.equal(parsePushSender({ name: '', colorKey: 'plaid' })?.colorKey, 'blurple');
  assert.equal(parsePushSender({ name: '\u{1F600}'.repeat(80) })?.name, '\u{1F600}'.repeat(64));
});

test('localizing a push keeps its sender', () => {
  const payload = { title: 'Ада', sender: SENDER, copy: { title: { key: 'ringTitle', args: { actor: 'Ада' } } } };
  const localized = localizeNotificationPayload(payload, 'en');
  assert.deepEqual(parsePushPayload(localized).sender, SENDER);
});
