import assert from 'node:assert/strict';
import test from 'node:test';
import { Pool } from 'pg';
import {
  CallFeedbackReceipt,
  type CallFeedbackBody,
  type CallFeedbackContextBody
} from '@voiceroom/shared/contracts/feedback';
import { Me } from '@voiceroom/shared/contracts/account';
import { eraseGuestMetrics } from '../../../src/domains/admin/metrics-history.repository.ts';
import { createCallFeedbackRepository } from '../../../src/domains/feedback/call-feedback.repository.ts';
import { runMigrations } from '../../../src/lib/migrate.ts';
import { kyselyOn } from '../../../src/platform/db/kysely.ts';
import { registerAccount, request, startApiServer } from '../../fakes/server-process.ts';
import { defined } from '../../helpers/assert-defined.ts';
import { rollBackThrough } from '../../migration-steps.ts';

const CLIENT = '6f1c2a3b-4d5e-4f60-8a7b-9c0d1e2f3a4b';
const GUEST = '6f1c2a3b-4d5e-4f60-8a7b-9c0d1e2f3a4c';
const IP_KEY = '9c9549894e7eac58';
const call: CallFeedbackBody['call'] = {
  roomId: 'kitchen',
  durationS: 90,
  peers: 1,
  platform: 'browser',
  quality: null
};
const context: CallFeedbackContextBody['context'] = {
  version: 1,
  overflow: false,
  polls: [{ beforeEndMs: 2000, receiveEngine: 'browser', rttMs: 45, jitterBufferMs: 30, uplink: null, mic: null }]
};

test('only the author of negative feedback can attach numeric polls to a uniquely matched finished stay', async (t) => {
  const { socketPath, databaseUrl, beforeCleanup } = await startApiServer(t, {
    prefix: 'voice-room-feedback-context-',
    env: { AUTH_RATE_LIMIT: '0', CALL_FEEDBACK_RATE_LIMIT: '0' }
  });
  const pool = new Pool({ connectionString: databaseUrl });
  beforeCleanup(() => pool.end());
  const db = kyselyOn(pool);
  const repo = createCallFeedbackRepository({ pool });
  const alice = await registerAccount(socketPath, 'alice');
  const bob = await registerAccount(socketPath, 'bob');
  const user = defined((await request(socketPath, { pathname: '/api/auth/me', cookie: alice }, Me)).body.user, 'alice');
  const leftAt = Date.now();
  const joined = new Date(leftAt - 90_000);
  const addStay = async (clientId: string, userId: string | null, roomId: string) => {
    const { id } = await db
      .insertInto('voice_sessions')
      .values({
        room_id: roomId,
        room_kind: 'main',
        client_id: clientId,
        user_id: userId,
        guest_id: userId ? null : clientId,
        ip_key: IP_KEY,
        joined_at: joined,
        metrics_admitted_at: joined,
        left_at: new Date(leftAt)
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    return id;
  };
  const unrelatedStay = await addStay(CLIENT, user.id, 'another-room');
  const stay = await addStay(CLIENT, user.id, call.roomId);
  const answer = (rating: CallFeedbackBody['rating']) =>
    request(
      socketPath,
      { method: 'POST', pathname: '/api/feedback/calls', cookie: alice, body: { rating, tags: [], call } },
      CallFeedbackReceipt
    );
  assert.equal((await answer('good')).body.feedbackId, undefined);
  const negative = await answer('bad');
  assert.equal(negative.status, 201);
  const feedbackId = defined(negative.body.feedbackId, 'negative feedback reference');
  const body = { feedbackId, clientId: CLIENT, context };
  const upload = (payload: object, cookie?: string) =>
    request(socketPath, {
      method: 'POST',
      pathname: '/api/feedback/calls/context',
      cookie,
      body: { endedAgoMs: Date.now() - leftAt, ...payload }
    });

  assert.equal((await upload(body, bob)).status, 404);
  assert.equal((await upload(body)).status, 404);
  assert.equal((await upload({ ...body, clientId: GUEST }, alice)).status, 404);
  await db.updateTable('call_feedback').set({ duration_s: 200 }).where('id', '=', feedbackId).execute();
  assert.equal((await upload(body, alice)).status, 404);
  await db.updateTable('call_feedback').set({ duration_s: 90 }).where('id', '=', feedbackId).execute();
  const ambiguous = await addStay(CLIENT, user.id, call.roomId);
  assert.equal((await upload(body, alice)).status, 404);
  await db.deleteFrom('voice_sessions').where('id', '=', ambiguous).execute();
  assert.equal((await upload({ ...body, context: { ...context, audio: 'unexpected' } }, alice)).status, 400);
  assert.equal(
    (
      await upload(
        { ...body, context: { ...context, polls: context.polls.map((poll) => ({ ...poll, peerId: CLIENT })) } },
        alice
      )
    ).status,
    400
  );
  assert.deepEqual(await repo.listContextForStays([stay, unrelatedStay]), []);

  const uploads = await Promise.all([upload(body, alice), upload(body, alice)]);
  assert.deepEqual(
    uploads.map(({ status }) => status),
    [200, 200]
  );
  assert.equal((await upload({ ...body, context: { ...context, overflow: true } }, alice)).status, 200);
  assert.deepEqual(await repo.listContextForStays([stay, unrelatedStay]), [{ feedbackId, stayId: stay, context }]);
  await db
    .updateTable('call_feedback')
    .set({ created_at: new Date(leftAt - 6 * 60_000) })
    .where('id', '=', feedbackId)
    .execute();
  assert.equal((await upload(body, alice)).status, 404);
  assert.ok(await db.selectFrom('call_feedback').select('id').where('id', '=', feedbackId).executeTakeFirst());

  const guestStay = await addStay(GUEST, null, call.roomId);
  const guestFeedbackId = defined(
    await repo.insert({ userId: null, guestId: GUEST, rating: 'bad', tags: [], comment: '', call }),
    'guest feedback reference'
  );
  const guestBody = { ...body, feedbackId: guestFeedbackId, clientId: GUEST, endedAgoMs: Date.now() - leftAt };
  assert.equal(await repo.attachContext(null, 'different-key', guestBody, Date.now()), false);
  assert.equal(await repo.attachContext(null, IP_KEY, guestBody, Date.now()), true);
  assert.equal((await repo.listContextForStays([guestStay])).length, 1);
  await eraseGuestMetrics(db, GUEST);
  assert.deepEqual(await repo.listContextForStays([guestStay]), []);
  assert.equal(await repo.attachContext(null, IP_KEY, guestBody, Date.now()), false);

  const eightDaysLater = new Date(Date.now() + 8 * 86_400_000);
  assert.deepEqual(await repo.listContextForStays([stay], eightDaysLater.getTime()), []);
  await repo.pruneContext(eightDaysLater);
  assert.deepEqual(await db.selectFrom('call_feedback_context').select('feedback_id').execute(), []);

  const logger = { log() {}, info() {}, warn() {}, error() {} };
  await rollBackThrough(databaseUrl, '20261221090000_create_call_feedback_context');
  assert.equal((await repo.listForRoomSpan(call.roomId, new Date(0), eightDaysLater)).length, 3);
  await runMigrations({ databaseUrl, logger });
  assert.deepEqual(await repo.listContextForStays([stay]), []);
});
