import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { Pool } from 'pg';
import { Me, SignedIn } from '@voiceroom/shared/contracts/account';

import { runMigrations } from '../../../src/lib/migrate.ts';
import { createUserStore } from '../../../src/app/user-store.ts';
import { hashSessionToken, publicUser, selfUser } from '../../../src/domains/account/user-records.ts';
import { Type } from 'typebox';
import { createTestDatabase } from '../../db-harness.ts';
import { queryRow } from '../../helpers/checked.ts';
import { rollBackThrough } from '../../migration-steps.ts';
import { storedUser } from '../../fakes/index.ts';
import { cookieFrom, request, startApiServer } from '../../fakes/server-process.ts';

const SILENT = { log() {}, info() {}, warn() {}, error() {} };
const MIGRATION = '20260916150000_backfill_desktop_app_marker';
const DESKTOP_APP =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) VoiceRoom/1.3.3 Chrome/138.0.0.0 Electron/37.2.0 Safari/537.36';
const CHROME =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/139.0.0.0 Safari/537.36';

async function metadataOf(pool: Pool, userId: string) {
  const result = await pool.query<{ metadata: Record<string, unknown>; updated_at: Date }>(
    `SELECT metadata, updated_at FROM users WHERE id = $1`,
    [userId]
  );
  const [row] = result.rows;
  assert.ok(row);
  return { metadata: row.metadata, updatedAt: row.updated_at.getTime() };
}

async function waitFor(check: () => Promise<boolean> | boolean, timeoutMs = 3000) {
  const started = Date.now();
  for (;;) {
    if (await check()) return;
    if (Date.now() - started > timeoutMs) throw new Error('Condition was not met in time');
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

async function setup(t: TestContext) {
  const { cleanup, databaseUrl } = await createTestDatabase(t);
  const pool = new Pool({ connectionString: databaseUrl });
  const store = createUserStore({ pool, logger: SILENT });
  t.after(async () => {
    await pool.end();
    await cleanup();
  });
  await runMigrations({ databaseUrl, logger: SILENT });
  return { databaseUrl, pool, store };
}

test('backfill marks desktop app users from sessions and login events, and only pre-release accounts as prompted', async (t) => {
  const { databaseUrl, pool, store } = await setup(t);

  const make = async (login: string, createdAt: string) => {
    const { user } = await store.createUser({ login, password: 'password123' });
    assert.ok(user);
    await pool.query(`UPDATE users SET created_at = $2, metadata = '{}'::jsonb WHERE id = $1`, [user.id, createdAt]);
    return user.id;
  };
  const sessionOnly = await make('session-only', '2026-09-01T10:00:00Z');
  const eventOnly = await make('event-only', '2026-09-02T10:00:00Z');
  const both = await make('both-sources', '2026-09-03T10:00:00Z');
  const browserOnly = await make('browser-only', '2026-09-04T10:00:00Z');
  const lateSignup = await make('late-signup', '2026-09-20T10:00:00Z');

  const insertSession = (userId: string, userAgent: string, createdAt: string) =>
    pool.query(
      `INSERT INTO sessions (id, user_id, created_at, last_seen_at, expires_at, user_agent)
     VALUES ($1, $2, $3, $3, now() + interval '1 day', $4)`,
      [crypto.randomBytes(16).toString('hex'), userId, createdAt, userAgent]
    );
  const insertEvent = (userId: string, client: string, createdAt: string) =>
    pool.query(`INSERT INTO account_login_events (user_id, kind, client, created_at) VALUES ($1, 'login', $2, $3)`, [
      userId,
      client,
      createdAt
    ]);
  await insertSession(sessionOnly, DESKTOP_APP, '2026-09-05T08:00:00Z');
  await insertSession(sessionOnly, CHROME, '2026-09-04T08:00:00Z');
  await insertEvent(eventOnly, 'VoiceRoom Desktop', '2026-09-06T08:00:00Z');
  await insertSession(both, DESKTOP_APP, '2026-09-10T08:00:00Z');
  await insertEvent(both, 'VoiceRoom Desktop', '2026-09-07T08:00:00Z');
  await insertSession(browserOnly, CHROME, '2026-09-08T08:00:00Z');
  await insertEvent(browserOnly, 'Chrome', '2026-09-08T08:00:00Z');

  const rollbackCount = await rollBackThrough(databaseUrl, MIGRATION);
  const up = await runMigrations({ databaseUrl, logger: SILENT });
  assert.equal(up.length, rollbackCount);

  const cutoff = Date.parse('2026-09-16T15:00:00Z');
  const expectations: Array<[string, number | undefined, number | undefined]> = [
    [sessionOnly, Date.parse('2026-09-05T08:00:00Z'), cutoff],
    [eventOnly, Date.parse('2026-09-06T08:00:00Z'), cutoff],
    [both, Date.parse('2026-09-07T08:00:00Z'), cutoff],
    [browserOnly, undefined, cutoff],
    [lateSignup, undefined, undefined]
  ];
  for (const [userId, desktopAppSeenAt, appPromptSeenAt] of expectations) {
    const { metadata } = await metadataOf(pool, userId);
    assert.equal(metadata.desktopAppSeenAt, desktopAppSeenAt, `desktopAppSeenAt for ${userId}`);
    assert.equal(metadata.appPromptSeenAt, appPromptSeenAt, `appPromptSeenAt for ${userId}`);
  }

  // Rolling back removes both keys; re-applying never marks a late signup as prompted.
  await rollBackThrough(databaseUrl, MIGRATION);
  for (const [userId] of expectations) {
    const { metadata } = await metadataOf(pool, userId);
    assert.equal('desktopAppSeenAt' in metadata || 'appPromptSeenAt' in metadata, false);
  }
  await runMigrations({ databaseUrl, logger: SILENT });
  assert.equal((await metadataOf(pool, lateSignup)).metadata.appPromptSeenAt, undefined);
});

test('a desktop session stamps the account once, and the marker outlives every session', async (t) => {
  const { pool, store } = await setup(t);
  const { user } = await store.createUser({ login: 'grace', password: 'password123' });
  assert.ok(user);
  assert.equal(selfUser(user).hasUsedDesktopApp, false);

  await store.createSession({
    credentialProof: { userId: user.id, passwordHash: user.passwordHash },
    userAgent: CHROME,
    now: 1_000
  });
  assert.equal(
    (await metadataOf(pool, user.id)).metadata.desktopAppSeenAt,
    undefined,
    'a browser session does not stamp'
  );

  const first = await store.createSession({
    credentialProof: { userId: user.id, passwordHash: user.passwordHash },
    userAgent: DESKTOP_APP,
    now: 2_000
  });
  const stamped = await metadataOf(pool, user.id);
  assert.equal(stamped.metadata.desktopAppSeenAt, 2_000);

  await store.createSession({
    credentialProof: { userId: user.id, passwordHash: user.passwordHash },
    userAgent: DESKTOP_APP,
    now: 3_000
  });
  assert.deepEqual(await metadataOf(pool, user.id), stamped, 'a second desktop login rewrites nothing');

  // Sessions go away on logout, expiry and password change; the marker stays.
  assert.equal(await store.deleteSession(first.token), true);
  await pool.query(`UPDATE sessions SET expires_at = now() - interval '1 second' WHERE user_id = $1`, [user.id]);
  await store.pruneSessions();
  await store.changePassword({ userId: user.id, currentPassword: 'password123', newPassword: 'password456' });
  const survivor = await store.getUserById(user.id);
  assert.ok(survivor);
  assert.equal(survivor.desktopAppSeenAt, 2_000);
  assert.equal(selfUser(survivor).hasUsedDesktopApp, true);
});

test('the hourly touch stamps a session that predates the marker, without rewriting the row later', async (t) => {
  const { pool, store } = await setup(t);
  const { user } = await store.createUser({ login: 'linus', password: 'password123' });
  assert.ok(user);
  const session = await store.createSession({
    credentialProof: { userId: user.id, passwordHash: user.passwordHash },
    userAgent: CHROME
  });
  await pool.query(`UPDATE sessions SET last_seen_at = now() - interval '2 hours' WHERE id = $1`, [
    hashSessionToken(session.token)
  ]);

  await store.getSessionUser(session.token, Date.now(), { userAgent: DESKTOP_APP });
  await waitFor(async () => Boolean((await metadataOf(pool, user.id)).metadata.desktopAppSeenAt));
  const stamped = await metadataOf(pool, user.id);

  await pool.query(`UPDATE sessions SET last_seen_at = now() - interval '2 hours' WHERE id = $1`, [
    hashSessionToken(session.token)
  ]);
  await store.getSessionUser(session.token, Date.now() + 5_000, { userAgent: DESKTOP_APP });
  await waitFor(async () => {
    const { touched } = await queryRow(
      pool,
      Type.Object({ touched: Type.Boolean() }),
      `SELECT last_seen_at > now() - interval '1 hour' AS touched FROM sessions WHERE id = $1`,
      [hashSessionToken(session.token)]
    );
    return touched;
  });
  assert.deepEqual(await metadataOf(pool, user.id), stamped);
});

test('the app prompt is recorded once per account', async (t) => {
  const { store } = await setup(t);
  const { user } = await store.createUser({ login: 'barbara', password: 'password123' });
  assert.ok(user);
  assert.equal(selfUser(user).appPromptSeen, false);

  assert.deepEqual(await store.markAppPromptSeen({ userId: user.id, now: 5_000 }), {
    status: 'seen',
    appPromptSeenAt: 5_000
  });
  assert.deepEqual(await store.markAppPromptSeen({ userId: user.id, now: 9_000 }), {
    status: 'seen',
    appPromptSeenAt: 5_000
  });
  assert.deepEqual(await store.markAppPromptSeen({ userId: crypto.randomUUID() }), {
    status: 'not_found',
    appPromptSeenAt: null
  });
  const prompted = await store.getUserById(user.id);
  assert.ok(prompted);
  assert.equal(selfUser(prompted).appPromptSeen, true);
});

test('the developer card is hidden once per account and a missing account is told apart', async (t) => {
  const { store } = await setup(t);
  const { user } = await store.createUser({ login: 'hidecard', password: 'password123' });
  assert.ok(user);
  assert.equal(selfUser(user).feedbackCardHidden, false);

  assert.deepEqual(await store.hideFeedbackCard({ userId: user.id, now: 5_000 }), { status: 'hidden' });
  assert.deepEqual(await store.hideFeedbackCard({ userId: user.id }), { status: 'hidden' });
  assert.deepEqual(await store.hideFeedbackCard({ userId: crypto.randomUUID(), now: Number.NaN }), {
    status: 'not_found'
  });
  const hidden = await store.getUserById(user.id);
  assert.ok(hidden);
  assert.equal(selfUser(hidden).feedbackCardHidden, true);
  assert.equal(hidden.feedbackCardHiddenAt, 5_000);
});

test('self-only flags never enter the public user shape other people receive', () => {
  const user = storedUser({
    id: 'u1',
    login: 'ada',
    displayName: 'Ada',
    createdAt: 1,
    avatarColorKey: 'blurple',
    presenceStatus: 'online',
    desktopAppSeenAt: 10,
    appPromptSeenAt: 20,
    feedbackCardHiddenAt: 30
  });
  const shared = publicUser(user);
  assert.equal('hasUsedDesktopApp' in shared, false);
  assert.equal('appPromptSeen' in shared, false);
  assert.equal('feedbackCardHidden' in shared, false);
  assert.deepEqual(selfUser(user), {
    ...shared,
    hasUsedDesktopApp: true,
    appPromptSeen: true,
    feedbackCardHidden: true
  });
});

test('self responses carry the flags and the app prompt endpoint records them', async (t) => {
  const { socketPath } = await startApiServer(t, { prefix: 'voice-room-marker-', env: { AUTH_RATE_LIMIT: '0' } });
  const credentials = { login: 'hedy', password: 'password123', passwordConfirm: 'password123' };

  const registered = await request(
    socketPath,
    {
      method: 'POST',
      pathname: '/api/auth/register',
      body: credentials,
      headers: { 'User-Agent': CHROME }
    },
    SignedIn
  );
  const cookie = cookieFrom(registered.setCookie);
  assert.equal(registered.status, 201);
  assert.equal(registered.body.user.hasUsedDesktopApp, false);
  assert.equal(registered.body.user.appPromptSeen, false);

  const fromApp = await request(
    socketPath,
    {
      method: 'POST',
      pathname: '/api/auth/login',
      body: { login: credentials.login, password: credentials.password },
      headers: { 'User-Agent': DESKTOP_APP }
    },
    SignedIn
  );
  assert.equal(fromApp.status, 200);
  assert.equal(
    fromApp.body.user.hasUsedDesktopApp,
    true,
    'the login response is built after the session stamps the marker'
  );

  const unauthenticated = await request(socketPath, {
    method: 'POST',
    pathname: '/api/auth/app-prompt/seen',
    body: {}
  });
  assert.equal(unauthenticated.status, 401);

  for (let attempt = 0; attempt < 2; attempt += 1) {
    const seen = await request(socketPath, {
      method: 'POST',
      pathname: '/api/auth/app-prompt/seen',
      body: {},
      cookie
    });
    assert.equal(seen.status, 200);
    assert.deepEqual(seen.body, { ok: true, appPromptSeen: true });
  }

  const me = await request(socketPath, { pathname: '/api/auth/me', cookie }, Me);
  assert.equal(me.status, 200);
  assert.equal(me.body.user?.hasUsedDesktopApp, true);
  assert.equal(me.body.user.appPromptSeen, true);
  assert.equal(me.body.user.feedbackCardHidden, false);

  // The developer card is hidden for good, and asking twice keeps it hidden.
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const hidden = await request(socketPath, {
      method: 'POST',
      pathname: '/api/auth/feedback-card/hidden',
      body: {},
      cookie
    });
    assert.equal(hidden.status, 200);
    assert.deepEqual(hidden.body, { ok: true, feedbackCardHidden: true });
  }
  const after = await request(socketPath, { pathname: '/api/auth/me', cookie }, Me);
  assert.equal(after.body.user?.feedbackCardHidden, true);
});
