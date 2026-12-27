import assert from 'node:assert/strict';
import test from 'node:test';
import {
  matchesVoiceContainer,
  parseByteRange,
  parseVoiceNote,
  voiceMimeType
} from '../../../src/domains/media/attachment.policy.ts';
import { localizeNotificationPayload } from '@voiceroom/shared/notification-text';
import { createNotificationDispatch } from '../../../src/domains/notifications/notification-dispatch.ts';
import type { SocialUser } from '../../../src/domains/social/social-views.ts';
import { fake } from '../../fakes/index.ts';

test('a voice description is bounded and keeps only its own fields', () => {
  const note = { durationMs: 600_000, peaks: Array.from({ length: 64 }, () => 100) };
  assert.deepEqual(parseVoiceNote({ ...note, extra: 'dropped' }), note);
  assert.deepEqual(parseVoiceNote({ durationMs: 1, peaks: [0] }), { durationMs: 1, peaks: [0] });
  for (const value of [
    null,
    {},
    { durationMs: 0, peaks: [1] },
    { durationMs: 600_001, peaks: [1] },
    { durationMs: 1.5, peaks: [1] },
    { durationMs: '5', peaks: [1] },
    { durationMs: 5, peaks: [] },
    { durationMs: 5, peaks: Array.from({ length: 65 }, () => 1) },
    { durationMs: 5, peaks: [101] },
    { durationMs: 5, peaks: [-1] },
    { durationMs: 5, peaks: [2.5] },
    { durationMs: 5, peaks: '1' }
  ]) {
    assert.equal(parseVoiceNote(value), null, JSON.stringify(value));
  }
});

test('only the three audio containers are voice, and their bytes must match the claim', () => {
  assert.equal(voiceMimeType('Audio/WebM; codecs=opus'), 'audio/webm');
  assert.equal(voiceMimeType('audio/mp4'), 'audio/mp4');
  assert.equal(voiceMimeType('audio/mpeg'), null);
  assert.equal(voiceMimeType(undefined), null);
  const mp4 = Buffer.from('\0\0\0\x1cftypiso5', 'latin1');
  const ogg = Buffer.from('OggS\0\x02', 'latin1');
  const webm = Buffer.from('\x1a\x45\xdf\xa3\x9fB\x82\x84webm', 'latin1');
  const matroska = Buffer.from('\x1a\x45\xdf\xa3\x9fB\x82\x88matroska', 'latin1');
  assert.equal(matchesVoiceContainer('audio/mp4', mp4), true);
  assert.equal(matchesVoiceContainer('audio/ogg', ogg), true);
  assert.equal(matchesVoiceContainer('audio/webm', webm), true);
  assert.equal(matchesVoiceContainer('audio/webm', matroska), false);
  assert.equal(matchesVoiceContainer('audio/webm', ogg), false);
  assert.equal(matchesVoiceContainer('audio/mp4', webm), false);
  assert.equal(matchesVoiceContainer('audio/ogg', Buffer.alloc(0)), false);
});

test('a single byte range is resolved against the object size', () => {
  assert.deepEqual(parseByteRange('bytes=0-1', 10), { start: 0, end: 1 });
  assert.deepEqual(parseByteRange('bytes=4-', 10), { start: 4, end: 9 });
  assert.deepEqual(parseByteRange('bytes=-3', 10), { start: 7, end: 9 });
  assert.deepEqual(parseByteRange('bytes=-30', 10), { start: 0, end: 9 });
  assert.deepEqual(parseByteRange('bytes=5-500', 10), { start: 5, end: 9 });
  assert.equal(parseByteRange('bytes=10-', 10), 'unsatisfiable');
  assert.equal(parseByteRange('bytes=-0', 10), 'unsatisfiable');
  for (const header of [undefined, '', 'bytes=-', 'bytes=3-1', 'bytes=0-1,4-5', 'items=0-1', 'bytes=a-b']) {
    assert.equal(parseByteRange(header, 10), null, String(header));
  }
});

test('a voice message without text is named in its notification and push', async () => {
  const notices: unknown[] = [];
  const pushes: unknown[] = [];
  const dispatch = createNotificationDispatch({
    push: () => ({
      config: { enabled: true },
      sendToUser: async (_userId, payload) => void pushes.push(payload)
    }),
    preferences: async () => ({ mutedPeerIds: [], privateNotifications: hidden }),
    notifyUser: (_userId, event) => notices.push(event),
    logger: () => ({ warn() {}, error() {} })
  });
  let hidden = false;
  const sender = fake<SocialUser>({ id: 'sender', displayName: 'Ann', login: 'ann' });
  const message = { id: 'm1', body: '', createdAt: 1, attachments: [{ voice: { durationMs: 1, peaks: [1] } }] };
  await dispatch.broadcastDmNotification('recipient', sender, message);
  hidden = true;
  await dispatch.broadcastDmNotification('recipient', sender, message);
  assert.partialDeepStrictEqual(notices[0], { message: { voice: true } });
  const [shown, quiet] = pushes;
  assert.ok(shown && quiet);
  assert.partialDeepStrictEqual(localizeNotificationPayload(shown, 'en'), { body: 'Voice message' });
  assert.partialDeepStrictEqual(localizeNotificationPayload(shown, 'fr'), { body: 'Message vocal' });
  assert.partialDeepStrictEqual(localizeNotificationPayload(shown, 'ru'), { body: 'Голосовое сообщение' });
  assert.partialDeepStrictEqual(localizeNotificationPayload(quiet, 'en'), {
    body: 'Open VoiceRoom to read the message.'
  });
});
