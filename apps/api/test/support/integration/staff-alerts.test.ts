// Against a real server: a support message and a call feedback answer reach
// the accounts of STAFF_ALERT_USER_IDS as a direct message from VoiceRoom, live
// and unread, though they never wrote to it; the alert opens no support thread.

import assert from 'node:assert/strict';
import test from 'node:test';
import { Pool } from 'pg';
import { OFFICIAL_ACCOUNT_ID } from '@voiceroom/shared/official-account';
import { hashPassword } from '../../../src/lib/password.ts';
import { cookieFrom, registerAccount, request, startApiServer } from '../../fakes/server-process.ts';
import { openWs, waitForWsType } from '../../ws-harness.ts';

const ROOT_ID = '00000000-0000-4000-8000-0000000000ad';
const ADMIN_ORIGIN = 'https://admin.example';

async function setup(t: test.TestContext, env: Record<string, string>) {
  const { socketPath, databaseUrl, beforeCleanup } = await startApiServer(t, {
    prefix: 'voice-room-staff-alerts-',
    env: { AUTH_RATE_LIMIT: '0', PLATFORM_ADMIN_USER_IDS: ROOT_ID, ADMIN_ORIGIN, ...env }
  });
  const pool = new Pool({ connectionString: databaseUrl });
  beforeCleanup(() => pool.end());
  await pool.query(`INSERT INTO users (id, login, display_name, password_hash) VALUES ($1, 'root', 'Root', $2)`, [
    ROOT_ID,
    await hashPassword('password123')
  ]);
  const signedIn = await request(socketPath, {
    method: 'POST',
    pathname: '/api/auth/login',
    body: { login: 'root', password: 'password123' }
  });
  const alice = await registerAccount(socketPath, 'alice');
  const write = (cookie: string) =>
    request(socketPath, {
      method: 'POST',
      pathname: `/api/dm/${OFFICIAL_ACCOUNT_ID}`,
      cookie,
      body: { text: 'Пропадает звук' }
    });
  const alerts = async () =>
    (
      await pool.query<{ body: string; read_at: Date | null }>(
        'SELECT body, read_at FROM direct_messages WHERE sender_id = $1 AND recipient_id = $2 ORDER BY created_at',
        [OFFICIAL_ACCOUNT_ID, ROOT_ID]
      )
    ).rows;
  return { socketPath, pool, root: cookieFrom(signedIn.setCookie), alice, write, alerts };
}

test('VoiceRoom writes to the named account about a support message and a feedback answer', async (t) => {
  const lab = await setup(t, { STAFF_ALERT_USER_IDS: ROOT_ID });
  const rootWs = openWs(lab.socketPath, { cookie: lab.root });
  t.after(() => rootWs.ws.close());
  await rootWs.ready;

  assert.equal((await lab.write(lab.alice)).status, 201);
  await waitForWsType(rootWs.frames, 'dm.message', ({ payload }) => /поддержку/.test(payload.message.body));
  await waitForWsType(rootWs.frames, 'notification.dm.message');
  const [support] = await lab.alerts();
  assert.match(support?.body ?? '', /alice[^]*https:\/\/admin\.example\/support$/);
  assert.equal(support?.read_at, null);

  const answered = await request(lab.socketPath, {
    method: 'POST',
    pathname: '/api/feedback/calls',
    body: {
      rating: 'bad',
      tags: ['delay'],
      comment: 'лагало',
      call: { roomId: 'gone-room', durationS: 90, peers: 2, platform: 'browser', quality: null }
    }
  });
  assert.equal(answered.status, 201);
  await waitForWsType(rootWs.frames, 'dm.message', ({ payload }) => /отзыв/.test(payload.message.body));
  const [, feedback] = await lab.alerts();
  assert.match(feedback?.body ?? '', /👎\nЗадержка\n«лагало»\nhttps:\/\/admin\.example\/quality\/feedback$/);

  const { rows } = await lab.pool.query<{ user_id: string }>('SELECT user_id FROM support_threads WHERE user_id = $1', [
    ROOT_ID
  ]);
  assert.deepEqual(rows, []);
  const thread = await request(lab.socketPath, { pathname: `/api/dm/${OFFICIAL_ACCOUNT_ID}`, cookie: lab.root });
  assert.equal(thread.status, 200);
});
