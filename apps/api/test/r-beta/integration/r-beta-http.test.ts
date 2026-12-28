// The R beta over HTTP, on a real server and database: the invitation of a guest
// and an account, anonymous statistics that need no session and leave none in
// the log, and the staff summary.

import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout } from 'node:timers/promises';
import { Pool } from 'pg';
import { Type } from 'typebox';
import { RecoveryCodesGenerated, SignedIn } from '@voiceroom/shared/contracts/account';
import { RBetaInvitation, RStatisticsSummary } from '@voiceroom/shared/contracts/r-beta';
import { hashPassword } from '../../../src/lib/password.ts';
import { cookieFrom, registerAccount, request, startApiServer } from '../../fakes/server-process.ts';
import { checked } from '../../helpers/checked.ts';
import { staffCookie } from '../../staff-session.ts';
import { dayFromNow, report } from './r-fixtures.ts';

const skip = !process.env.TEST_DATABASE_URL;
const ADMIN_ID = '00000000-0000-4000-8000-0000000000ad';

async function setup(t: test.TestContext, env: Record<string, string> = {}) {
  const { socketPath, databaseUrl, beforeCleanup, logs } = await startApiServer(t, {
    prefix: 'voice-room-r-beta-',
    env: {
      LOG_LEVEL: 'info',
      AUTH_RATE_LIMIT: '0',
      PLATFORM_ADMIN_USER_IDS: ADMIN_ID,
      R_ACCESS: 'testers',
      R_BETA_INVITES: 'on',
      ...env
    }
  });
  const pool = new Pool({ connectionString: databaseUrl });
  beforeCleanup(() => pool.end());
  return { socketPath, pool, logs };
}

test('the invitation answers a guest and an account, and stops once the account used R', { skip }, async (t) => {
  const { socketPath, pool } = await setup(t);
  const read = async (cookie?: string) => {
    const answer = await request(socketPath, { pathname: '/api/r-beta', cookie }, RBetaInvitation);
    assert.equal(answer.status, 200);
    return answer.body;
  };

  assert.deepEqual(await read(), {
    ok: true,
    apply: false,
    invite: false,
    gain: { voiceCpu: null, streamCpu: null, voiceMemoryMb: null, streamMemoryMb: null },
    download: null
  });

  const cookie = await registerAccount(socketPath, 'ada');
  assert.equal((await read(cookie)).apply, true);
  await pool.query(`INSERT INTO rooms (id, creator_ip, is_static, name) VALUES ('porch', '', false, 'Porch')`);
  await pool.query(
    `INSERT INTO voice_sessions (room_id, user_id, joined_at, left_at, client)
     SELECT 'porch', id, now() - interval '1 minute', now(), 'desktop_rust' FROM users WHERE login = 'ada'`
  );
  assert.equal((await read(cookie)).apply, false);

  const bob = await registerAccount(socketPath, 'bob');
  assert.equal((await read(bob)).apply, true);
  await pool.query(`INSERT INTO r_testers (user_id) SELECT id FROM users WHERE login = 'bob'`);
  assert.equal((await read(bob)).apply, false);
  await pool.query(`DELETE FROM r_testers`);
  await pool.query(
    `UPDATE sessions SET user_agent = 'VoiceRoomRust/0.10.0' WHERE user_id = (SELECT id FROM users WHERE login = 'bob')`
  );
  assert.equal((await read(bob)).apply, false);
});

test('statistics need no session, keep no account or address, and a later report replaces', { skip }, async (t) => {
  const { socketPath, pool, logs } = await setup(t);
  const send = (body: unknown, extra: { cookie?: string; headers?: Record<string, string> } = {}) =>
    request(socketPath, { method: 'POST', pathname: '/api/metrics/r', body, ...extra });
  const rows = async () =>
    (
      await pool.query<{ id: string; day: string; received: string; report: Record<string, unknown> }>(
        `SELECT id, day::text, received::text, report FROM r_statistics_reports ORDER BY day`
      )
    ).rows;

  const cookie = await registerAccount(socketPath, 'grace');
  const first = report({ cpu: { name: 'Secret CPU', threads: 8 } });
  const sent = await send(first, {
    cookie,
    headers: { authorization: 'Bearer secret', 'x-forwarded-for': '203.0.113.9' }
  });
  assert.deepEqual([sent.status, sent.body, sent.setCookie], [200, { ok: true }, []]);
  assert.equal((await send({ ...first, launches: 7 })).status, 200);
  assert.equal((await send({ ...first, day: dayFromNow(-2) })).status, 200);

  const stored = await rows();
  assert.equal(stored.length, 2);
  const [, later] = stored;
  assert.equal(later?.report.launches, 7);
  assert.equal(later?.received, dayFromNow(0));
  const { id: _id, day: _day, ...facts } = first;
  assert.deepEqual(later?.report, { ...facts, launches: 7 });

  for (const [name, body] of Object.entries({
    'too old': { ...first, day: dayFromNow(-15) },
    'too far ahead': { ...first, day: dayFromNow(2) },
    'no such date': { ...first, day: '2026-02-30' },
    'an unknown field': { ...first, userId: 'u1' },
    'an unknown nested field': { ...first, cpu: { ...first.cpu, serial: 'x' } },
    'a NUL in a name': { ...first, gpus: ['a\u0000b'] },
    'another version': { ...first, v: 2 }
  }))
    assert.equal((await send(body)).status, 400, name);
  assert.equal((await send({ ...first, gpus: ['x'.repeat(17 * 1024)] })).status, 413);
  assert.equal((await send(report({ day: dayFromNow(-14) }))).status, 200);
  assert.equal((await send(report({ day: dayFromNow(1) }))).status, 200);
  assert.equal((await rows()).length, 4);

  await setTimeout(100);
  const lines = logs.stdout.split('\n').filter((line) => line.includes('/api/metrics/r'));
  assert.ok(lines.length > 0, 'the route is logged');
  for (const line of lines) {
    const entry = checked(Type.Record(Type.String(), Type.Unknown()), JSON.parse(line), 'a log line');
    assert.equal(entry.ipHash, undefined);
    assert.equal(entry.userId, undefined);
  }
  for (const secret of ['Secret CPU', first.id, '203.0.113.9', 'Bearer secret'])
    assert.equal(logs.stdout.includes(secret), false, secret);

  // Sixty an hour from one address, whatever it sends.
  let limited = false;
  for (let attempt = 0; attempt < 61 && !limited; attempt += 1) limited = (await send({})).status === 429;
  assert.equal(limited, true);
});

test('staff read a summary of a range of days; others are refused', { skip }, async (t) => {
  const { socketPath, pool } = await setup(t);
  await pool.query(`INSERT INTO users (id, login, display_name, password_hash) VALUES ($1, 'root', 'Root', $2)`, [
    ADMIN_ID,
    await hashPassword('password123')
  ]);
  const signedIn = await request(
    socketPath,
    { method: 'POST', pathname: '/api/auth/login', body: { login: 'root', password: 'password123' } },
    SignedIn
  );
  const admin = await staffCookie(socketPath, cookieFrom(signedIn.setCookie));
  const send = (body: unknown) => request(socketPath, { method: 'POST', pathname: '/api/metrics/r', body });
  const hardware = { encoder: 'NVENC', hardware: true, width: 2560, height: 1440, fpsAsked: 60 };
  const software = { encoder: 'libvpx', hardware: false, width: 1920, height: 1080, fpsAsked: 30 };
  const stream = { minutes: 30, cpuMedian: 10, cpuP95: 20, memoryMedianMb: 300 };
  const one = report({
    stream,
    streams: [{ ...hardware, minutes: 30, fpsMedian: 58 }],
    freezes: 2,
    encoderFallbacks: 1
  });
  await send(one);
  await send(report({ id: one.id, day: dayFromNow(-2), voice: undefined }));
  await send(
    report({
      cpu: { name: 'Other CPU', threads: 4 },
      app: '1.1.0',
      voice: { minutes: 10, cpuMedian: 4, cpuP95: 9, memoryMedianMb: 140 },
      streams: [{ ...software, minutes: 10, fpsMedian: 30 }]
    })
  );
  await send(report({ day: dayFromNow(-10) }));

  const pathname = `/api/admin/metrics/r?from=${dayFromNow(-5)}`;
  const answer = await request(socketPath, { pathname, cookie: admin }, RStatisticsSummary);
  assert.equal(answer.status, 200);
  const { from: _from, to: _to, ...summary } = answer.body;
  assert.deepEqual(summary, {
    ok: true,
    reports: 3,
    ids: 2,
    versions: [
      { name: '1.0.0', ids: 1 },
      { name: '1.1.0', ids: 1 }
    ],
    cpus: [
      { name: 'Common CPU', ids: 1 },
      { name: 'Other CPU', ids: 1 }
    ],
    gpus: [{ name: 'Common GPU', ids: 2 }],
    voice: { reports: 2, cpuMedian: 3, memoryMedianMb: 120 },
    stream: { reports: 1, cpuMedian: 10, memoryMedianMb: 300 },
    encoders: [
      { encoder: 'NVENC', hardware: true, ids: 1, minutes: 30, fpsMedian: 58 },
      { encoder: 'libvpx', hardware: false, ids: 1, minutes: 10, fpsMedian: 30 }
    ],
    hardwareShare: 0.75,
    uncleanEnds: 3,
    freezes: 2,
    encoderFallbacks: 1
  });
  assert.equal((await request(socketPath, { pathname })).status, 401);
});

const rustHeaders = { 'user-agent': 'VoiceRoomRust/0.10.1' };

test(
  'closed access checks credentials first and issues no token, cookie or account on refusal',
  { skip },
  async (t) => {
    const { socketPath, pool } = await setup(t);
    const post = (path: string, body: object, headers = rustHeaders) =>
      request(socketPath, { method: 'POST', pathname: '/api/auth/' + path, body, headers });
    const password = 'password123';
    const registration = { login: 'ada', displayName: 'Ada', password, passwordConfirm: password };
    const credentials = { login: 'ada', password };
    const refused = async (result: ReturnType<typeof post>) => {
      const answer = await result;
      assert.equal(answer.status, 403);
      assert.deepEqual(answer.setCookie, []);
      assert.deepEqual(answer.body, { ok: false, code: 'r_test_closed', error: 'Закрытый тест VoiceRoom R' });
    };

    await refused(post('register', registration));
    assert.equal((await pool.query("SELECT id FROM users WHERE login = 'ada'")).rowCount, 0);
    const browser = await registerAccount(socketPath, 'ada');
    const generated = await request(
      socketPath,
      {
        method: 'POST',
        pathname: '/api/auth/recovery-codes',
        cookie: browser,
        body: { currentPassword: password }
      },
      RecoveryCodesGenerated
    );
    const code = generated.body.codes[0];
    assert.ok(code);
    const wrong = await post('login', { ...credentials, password: 'wrong-password' });
    assert.equal(wrong.status, 401);
    assert.deepEqual(wrong.setCookie, []);
    await refused(post('login', credentials));
    await pool.query("UPDATE users SET blocked_at = now() WHERE login = 'ada'");
    const blocked = await post('login', credentials);
    assert.equal(blocked.status, 403);
    assert.equal(blocked.body.code, 'account_blocked');
    assert.deepEqual(blocked.setCookie, []);
    await pool.query("UPDATE users SET blocked_at = NULL WHERE login = 'ada'");
    const recovery = { login: 'ada', code, newPassword: 'newpassword123' };
    const wrongRecovery = await post('recover', { ...recovery, code: 'WRONGCODE' });
    assert.equal(wrongRecovery.status, 401);
    await refused(post('recover', recovery));
    const rows = await pool.query<{ user_agent: string }>(
      `SELECT s.user_agent FROM sessions s JOIN users u ON u.id = s.user_id WHERE u.login = 'ada'`
    );
    assert.equal(rows.rowCount, 1);
    assert.equal((await pool.query('SELECT 1 FROM account_recovery_codes WHERE used_at IS NOT NULL')).rowCount, 0);
    assert.equal(
      (
        await request(socketPath, {
          method: 'POST',
          pathname: '/api/auth/account/deletion',
          cookie: browser,
          body: { currentPassword: password }
        })
      ).status,
      200
    );

    assert.equal((await post('account/restore', { ...credentials, password: 'wrong-password' })).status, 401);
    await refused(post('account/restore', credentials));
    assert.equal(
      (await pool.query("SELECT 1 FROM users WHERE login = 'ada' AND deletion_requested_at IS NOT NULL")).rowCount,
      1
    );
    await pool.query("INSERT INTO r_testers (user_id) SELECT id FROM users WHERE login = 'ada'");
    const restored = await post('account/restore', credentials);
    assert.equal(restored.status, 200);
    assert.ok(restored.setCookie.length);
    const recovered = await post('recover', recovery);
    assert.equal(recovered.status, 200);
    assert.ok(recovered.setCookie.length);
  }
);

test('open self-hosting allows R registration and sign-in and keeps the invitation off', { skip }, async (t) => {
  const { socketPath } = await setup(t, { R_ACCESS: '' });
  const password = 'password123';
  const registered = await request(socketPath, {
    method: 'POST',
    pathname: '/api/auth/register',
    headers: rustHeaders,
    body: { login: 'ada', displayName: 'Ada', password, passwordConfirm: password }
  });
  assert.equal(registered.status, 201);
  const signedIn = await request(socketPath, {
    method: 'POST',
    pathname: '/api/auth/login',
    headers: rustHeaders,
    body: { login: 'ada', password }
  });
  assert.equal(signedIn.status, 200);
  const read = await request(
    socketPath,
    {
      pathname: '/api/r-beta',
      cookie: cookieFrom(signedIn.setCookie)
    },
    RBetaInvitation
  );
  assert.equal(read.body.apply, false);
});
