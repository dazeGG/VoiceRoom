import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { setTimeout } from 'node:timers/promises';
import { Pool } from 'pg';
import { ROLE_PERMISSIONS } from '@voiceroom/shared/contracts/staff';
import {
  DESKTOP_ACTIVATION_RETRY_STATUS,
  type DesktopLifecycleFact
} from '@voiceroom/shared/contracts/desktop-telemetry';
import { createApiRuntime } from '../../../src/app/api-runtime.ts';
import { hashSessionToken } from '../../../src/domains/account/user-records.ts';
import { DAY_MS } from '../../../src/domains/admin/metrics-calendar.policy.ts';
import {
  eraseDesktopMetrics,
  recordDesktopActivation,
  recordDesktopFact,
  writeDesktop
} from '../../../src/domains/admin/metrics-desktop.repository.ts';
import { createMetricsDesktopService } from '../../../src/domains/admin/metrics-desktop.service.ts';
import { createMetricsHistoryService } from '../../../src/domains/admin/metrics-history.service.ts';
import { createGuestMessageCapture } from '../../../src/domains/admin/metrics-guest-message.repository.ts';
import { createDesktopReleaseService } from '../../../src/domains/ops/desktop-release.service.ts';
import { runMigrations } from '../../../src/lib/migrate.ts';
import { kyselyOn } from '../../../src/platform/db/kysely.ts';
import { lockKeys, lockXact } from '../../../src/platform/db/locks.ts';
import { createTestDatabase } from '../../db-harness.ts';
import { cookieFrom, registerAccount, request, startApiServer } from '../../fakes/server-process.ts';
import { rollBackThrough } from '../../migration-steps.ts';

const skip = !process.env.TEST_DATABASE_URL;
const lifecycle = '/api/metrics/desktop/lifecycle';
const activation = '/api/metrics/desktop/activation';
const origin = { host: 'desktop.test', origin: 'https://desktop.test', 'user-agent': 'VoiceRoom/2.0.0 Electron/30' };
const silent = { log() {}, info() {}, warn() {}, error() {} };
const addressKey = 'test-address-key';
const fact = (installationId: string, at: Date) => ({
  installationId,
  at: at.toISOString(),
  factId: randomUUID(),
  kind: 'first_launch' as const,
  platform: 'win32' as const,
  arch: 'x64' as const,
  version: '2.0.0'
});

test('a conversion, Desktop and guest-message burst shares at most three pool checkouts', { skip }, async (t) => {
  const { databaseUrl, pool, cleanup } = await createTestDatabase(t);
  const runtime = createApiRuntime({ env: { NODE_ENV: 'test', SITE_ORIGIN: origin.origin } });
  runtime.services.connect({ databaseUrl, logger: silent });
  const app = runtime.createApp();
  t.after(async () => {
    await app.close();
    await runtime.closeStores();
    await cleanup();
  });
  await app.ready();
  const sharedPool = runtime.services.getPool();
  assert.ok(sharedPool);
  const guestMessage = createGuestMessageCapture(kyselyOn(sharedPool));
  const gate = await pool.connect();
  const blocked: PromiseLike<unknown>[] = [];
  const waitFor = async (table: string, expected: number) => {
    for (let attempt = 0; attempt < 75; attempt++) {
      const { rows } = await pool.query<{ n: number }>(
        'SELECT count(*)::int AS n FROM pg_locks WHERE relation = $1::regclass AND NOT granted',
        [table]
      );
      if (rows[0]?.n === expected) return;
      await setTimeout(10);
    }
    assert.fail(`Expected ${expected} blocked writes for ${table}`);
  };
  const conversion = () =>
    app.inject({
      method: 'POST',
      url: '/api/metrics/conversion',
      payload: { kind: 'sighting', guestId: randomUUID() }
    });
  const desktop = () =>
    app.inject({
      method: 'POST',
      url: lifecycle,
      payload: fact(randomUUID(), new Date())
    });
  try {
    await gate.query('BEGIN');
    await gate.query('LOCK TABLE metrics_guest_intake_days, metrics_desktop_guard IN ACCESS EXCLUSIVE MODE');
    blocked.push(conversion(), conversion());
    await waitFor('metrics_guest_intake_days', 2);
    blocked.push(desktop());
    await waitFor('metrics_desktop_guard', 1);
    const excess = await Promise.all(
      Array.from({ length: 4 }, async () => {
        const [arrival, launch] = await Promise.all([
          conversion(),
          desktop(),
          guestMessage(randomUUID(), randomUUID(), new Date())
        ]);
        return [arrival.statusCode, launch.statusCode];
      })
    );
    assert.deepEqual(
      excess,
      Array.from({ length: 4 }, () => [200, DESKTOP_ACTIVATION_RETRY_STATUS])
    );
    await waitFor('metrics_guest_intake_days', 2);
    await waitFor('metrics_desktop_guard', 1);
  } finally {
    await gate.query('ROLLBACK');
    gate.release();
    await Promise.all(blocked);
  }
  const db = kyselyOn(pool);
  assert.deepEqual(await db.selectFrom('metrics_guest_messages').selectAll().execute(), []);
  await guestMessage(randomUUID(), randomUUID(), new Date());
  assert.equal((await db.selectFrom('metrics_guest_messages').selectAll().execute()).length, 1);
});

test(
  'Desktop HTTP intake validates, deduplicates, resolves the account only on activation and degrades independently',
  { skip },
  async (t) => {
    const { databaseUrl, socketPath, beforeCleanup } = await startApiServer(t, {
      prefix: 'desktop-metrics-',
      env: { SITE_ORIGIN: origin.origin }
    });
    const pool = new Pool({ connectionString: databaseUrl });
    beforeCleanup(() => pool.end());
    const db = kyselyOn(pool);
    const send = (pathname: string, body: unknown, cookie?: string, headers = origin) =>
      request(socketPath, { method: 'POST', pathname, body, cookie, headers });
    const registerDesktop = async (login: string) => {
      const response = await send('/api/auth/register', { login, password: 'password123' });
      assert.equal(response.status, 201);
      return cookieFrom(response.setCookie);
    };

    const first = fact(randomUUID(), new Date());
    const cookie = await registerDesktop('desktop-metrics');
    const firstAccount = await db
      .selectFrom('users')
      .select('id')
      .where('login', '=', 'desktop-metrics')
      .executeTakeFirstOrThrow();
    assert.equal((await send(lifecycle, { ...first, userId: firstAccount.id })).status, 400);
    assert.equal((await send(lifecycle, { ...first, at: '2027-02-31T12:00:00.000Z' })).status, 400);
    assert.equal((await send(lifecycle, { ...first, at: new Date(Date.now() + DAY_MS).toISOString() })).status, 400);
    assert.equal(
      (await send(lifecycle, { ...first, at: new Date(Date.now() - 8 * DAY_MS).toISOString() })).status,
      400
    );
    assert.equal((await send(lifecycle, { ...first, version: 'https://example.test/a' })).status, 400);
    assert.equal((await send(lifecycle, { ...first, arch: 'mystery' })).status, 400);
    const awaitingLaunch = await send(activation, { installationId: first.installationId }, cookie);
    assert.equal(awaitingLaunch.status, DESKTOP_ACTIVATION_RETRY_STATUS);
    assert.deepEqual(await db.selectFrom('metrics_desktop_installations').selectAll().execute(), []);
    assert.deepEqual(await db.selectFrom('metrics_desktop_activations').selectAll().execute(), []);
    assert.deepEqual(
      await db
        .selectFrom('sessions')
        .select('desktop_activation_claimed')
        .where('user_id', '=', firstAccount.id)
        .execute(),
      [{ desktop_activation_claimed: false }]
    );
    assert.equal((await send(lifecycle, first, cookie)).status, 200);
    assert.equal((await send(lifecycle, first)).status, 200);
    assert.equal((await send(lifecycle, { ...first, factId: randomUUID() })).status, 200);
    assert.deepEqual(await db.selectFrom('metrics_desktop_activations').selectAll().execute(), []);
    const daily = {
      ...first,
      factId: randomUUID(),
      kind: 'daily_use',
      shellVisible: false,
      inCall: false,
      trustedUsage: false
    };
    assert.equal((await send(lifecycle, daily)).status, 200);
    assert.equal((await send(lifecycle, { ...daily, factId: randomUUID() })).status, 200);
    const detail = await db.selectFrom('metrics_desktop_facts').selectAll().orderBy('kind').execute();
    assert.deepEqual(
      detail.map(({ kind }) => kind),
      ['daily_use', 'first_launch']
    );
    assert.deepEqual(Object.keys(detail[0] ?? {}).sort(), [
      'arch',
      'at',
      'day',
      'fact_id',
      'in_call',
      'installation_id',
      'kind',
      'platform',
      'received_at',
      'shell_visible',
      'trusted_usage',
      'version'
    ]);
    assert.deepEqual(await db.selectFrom('metrics_guest_sightings').selectAll().execute(), []);

    const payload = { installationId: first.installationId };
    const second = fact(randomUUID(), new Date());
    const secondPayload = { installationId: second.installationId };
    assert.equal((await send(activation, { ...payload, accountId: firstAccount.id }, cookie)).status, 400);
    assert.equal((await send(activation, payload)).status, 401);
    assert.equal((await send(activation, payload, cookie, { ...origin, origin: 'https://other.test' })).status, 403);
    assert.equal((await send(activation, payload, cookie, { ...origin, 'user-agent': 'Chrome/100' })).status, 403);
    assert.equal(
      (await send(activation, payload, await registerAccount(socketPath, 'desktop-browser-session'))).status,
      401
    );
    assert.equal((await send(activation, secondPayload, cookie)).status, DESKTOP_ACTIVATION_RETRY_STATUS);
    assert.equal(
      await db
        .selectFrom('metrics_desktop_installations')
        .select('id')
        .where('id', '=', second.installationId)
        .executeTakeFirst(),
      undefined
    );
    assert.equal((await send(lifecycle, { ...second, kind: 'launch', factId: randomUUID() })).status, 200);
    assert.equal((await send(activation, secondPayload, cookie)).status, DESKTOP_ACTIVATION_RETRY_STATUS);
    assert.deepEqual(await db.selectFrom('metrics_desktop_activations').selectAll().execute(), []);
    assert.equal((await send(activation, payload, cookie)).status, 200);
    assert.equal((await send(activation, payload, cookie)).status, 200);
    assert.equal((await send(lifecycle, second)).status, 200);
    assert.equal((await send(activation, secondPayload, cookie)).status, 200);
    assert.deepEqual(await db.selectFrom('metrics_desktop_activations').selectAll().execute(), [
      { installation_id: first.installationId, account_id: firstAccount.id }
    ]);
    await db.updateTable('users').set({ deleted_at: new Date() }).where('id', '=', firstAccount.id).execute();
    assert.deepEqual(await db.selectFrom('metrics_desktop_activations').selectAll().execute(), []);
    const otherCookie = await registerDesktop('other-desktop');
    assert.equal((await send(activation, payload, otherCookie)).status, 200);
    assert.deepEqual(await db.selectFrom('metrics_desktop_activations').selectAll().execute(), []);
    assert.equal(
      (await request(socketPath, { pathname: '/api/admin/metrics/desktop', cookie: otherCookie })).status,
      403
    );

    await db.transaction().execute(async (trx) => {
      await lockXact(trx, lockKeys.metricsHistory);
      assert.equal((await send(lifecycle, { ...first, kind: 'launch', factId: randomUUID() })).status, 503);
      assert.ok(await registerAccount(socketPath, 'intake-unavailable'));
    });
    let limited = false;
    for (let attempt = 0; attempt <= 120; attempt++) {
      const result = await send(lifecycle, first);
      if (result.status === 429) {
        assert.ok(Number(result.headers['retry-after']) > 0);
        limited = true;
        break;
      }
      assert.equal(result.status, 200);
    }
    assert.equal(limited, true);
  }
);

test('Desktop caps unseen IDs per address and Moscow day and keeps known writes successful', { skip }, async (t) => {
  const { pool, cleanup, databaseUrl } = await createTestDatabase(t);
  const db = kyselyOn(pool);
  const beforeMidnight = Date.parse('2027-01-03T20:59Z');
  await db
    .updateTable('metrics_desktop_guard')
    .set({ observed_from: new Date(beforeMidnight - DAY_MS) })
    .execute();
  t.mock.timers.enable({ apis: ['Date'], now: beforeMidnight });
  const runtime = createApiRuntime({ env: { NODE_ENV: 'test', SITE_ORIGIN: origin.origin, TRUST_PROXY: 'true' } });
  runtime.services.connect({ databaseUrl, logger: silent });
  const app = runtime.createApp();
  t.after(async () => {
    await app.close();
    await runtime.closeStores();
    await cleanup();
  });
  const send = async (payload: DesktopLifecycleFact, ip = '192.0.2.1') => {
    const response = await app.inject({
      method: 'POST',
      url: lifecycle,
      headers: { ...origin, 'x-forwarded-for': ip },
      payload
    });
    assert.equal(response.statusCode, 200);
    assert.deepEqual(response.json(), { ok: true });
  };
  const known = fact(randomUUID(), new Date());
  await send(known);
  for (let i = 0; i < 9; i++) await send(fact(randomUUID(), new Date()));
  const denied = fact(randomUUID(), new Date());
  await send(denied);
  await send(denied);
  await send({ ...fact(known.installationId, new Date()), kind: 'version_update' });
  const facts = () => db.selectFrom('metrics_desktop_facts').select(['installation_id', 'kind']).execute();
  const capped = await facts();
  assert.equal(capped.length, 11);
  assert.ok(
    capped.some(({ installation_id, kind }) => installation_id === known.installationId && kind === 'version_update')
  );
  assert.ok(capped.every(({ installation_id }) => installation_id !== denied.installationId));
  await send(fact(randomUUID(), new Date()), '192.0.2.2');
  assert.equal((await facts()).length, 12);
  t.mock.timers.setTime(beforeMidnight + 60_000);
  await send(denied);
  assert.ok((await facts()).some(({ installation_id }) => installation_id === denied.installationId));
});

test(
  'A Desktop activation retry across Moscow midnight neither marks activity nor touches the session',
  { skip },
  async (t) => {
    const { pool, cleanup, databaseUrl } = await createTestDatabase(t);
    const db = kyselyOn(pool);
    const clock = Date.parse('2027-01-03T20:59Z');
    const first = fact(randomUUID(), new Date(clock));
    const user = 'desktop-midnight';
    const token = 'desktop-midnight-token';
    const tokenHash = hashSessionToken(token);
    // An old last-seen timestamp makes any accidental sliding refresh observable.
    const sessionTimes = { last_seen_at: new Date(clock - DAY_MS), expires_at: new Date(clock + DAY_MS) };
    await db
      .updateTable('metrics_desktop_guard')
      .set({ observed_from: new Date(clock - DAY_MS) })
      .execute();
    await db.insertInto('users').values({ id: user, login: user, password_hash: 'unused' }).execute();
    await db
      .insertInto('sessions')
      .values({
        id: tokenHash,
        user_id: user,
        user_agent: origin['user-agent'],
        created_at: new Date(clock),
        ...sessionTimes
      })
      .execute();
    await db.insertInto('user_activity_days').values({ user_id: user, day: '2027-01-03', desktop_app: true }).execute();
    t.mock.timers.enable({ apis: ['Date'], now: clock });
    const runtime = createApiRuntime({ env: { NODE_ENV: 'test', SITE_ORIGIN: origin.origin } });
    runtime.services.connect({ databaseUrl, logger: silent });
    const app = runtime.createApp();
    t.after(cleanup);
    try {
      assert.equal(
        (await app.inject({ method: 'POST', url: lifecycle, payload: first, headers: origin })).statusCode,
        200
      );
      const activate = () =>
        app.inject({
          method: 'POST',
          url: activation,
          headers: { ...origin, cookie: `${runtime.config.SESSION_COOKIE_NAME}=${token}` },
          payload: { installationId: first.installationId }
        });
      assert.equal((await activate()).statusCode, 200);
      t.mock.timers.setTime(clock + 60_000);
      assert.equal((await activate()).statusCode, 200);
    } finally {
      await app.close();
      await runtime.closeStores();
    }
    assert.deepEqual(await db.selectFrom('metrics_desktop_activations').select('installation_id').execute(), [
      { installation_id: first.installationId }
    ]);
    assert.deepEqual(
      await db
        .selectFrom('sessions')
        .select(['last_seen_at', 'expires_at'])
        .where('id', '=', tokenHash)
        .executeTakeFirst(),
      sessionTimes
    );
    assert.equal(
      await db
        .selectFrom('user_activity_days')
        .select('day')
        .where('user_id', '=', user)
        .where('day', '=', new Date('2027-01-04'))
        .executeTakeFirst(),
      undefined
    );
  }
);

test(
  'Desktop coverage starts on acceptance and the funnel uses server time at both 30-day bounds',
  { skip },
  async (t) => {
    const { pool, cleanup } = await createTestDatabase(t);
    t.after(cleanup);
    const db = kyselyOn(pool);
    const start = Date.parse('2027-01-03T12:00Z');
    let now = start;
    await db
      .updateTable('metrics_desktop_guard')
      .set({ observed_from: new Date(start - DAY_MS) })
      .execute();
    const report = createMetricsDesktopService({
      database: () => db,
      now: () => now,
      staff: { can: async () => true },
      acquisition: async () => null,
      release: { latest: async () => ({ status: 'unavailable' }) }
    });
    const launchDay = { from: '2027-01-03', to: '2027-01-03' };
    const lifecycleReport = () => report('admin', launchDay).then((result) => result?.lifecycle);
    const capture = (input: DesktopLifecycleFact) =>
      writeDesktop(db, (trx) => recordDesktopFact(trx, input, new Date(input.at), new Date(now), addressKey));
    const use = (id: string, clientAt: number) =>
      capture({
        ...fact(id, new Date(clientAt)),
        kind: 'daily_use',
        shellVisible: true,
        inCall: false,
        trustedUsage: false
      });
    const activate = async (id: string, session: string, sessionAt = now) => {
      await db
        .insertInto('sessions')
        .values({
          id: session,
          user_id: 'clock-user',
          user_agent: origin['user-agent'],
          created_at: new Date(sessionAt),
          last_seen_at: new Date(sessionAt),
          expires_at: new Date(now + DAY_MS)
        })
        .execute();
      assert.equal(
        await db.transaction().execute((trx) => recordDesktopActivation(trx, id, session, new Date(now))),
        'done'
      );
    };
    await db.insertInto('users').values({ id: 'clock-user', login: 'clock-user', password_hash: 'unused' }).execute();
    assert.equal(await lifecycleReport(), null);
    await capture(fact(randomUUID(), new Date(start - 2 * DAY_MS)));
    assert.equal(await lifecycleReport(), null);

    const before = randomUUID();
    const lower = randomUUID();
    const inside = randomUUID();
    const upper = randomUUID();
    now = start - 1;
    await use(before, start + 60_000);
    now = start;
    for (const id of [before, lower, inside, upper]) await capture(fact(id, new Date(start + 4 * 60_000)));
    const fastUpdate = { ...fact(lower, new Date(start + 4 * 60_000)), kind: 'version_update' as const };
    await capture(fastUpdate);
    await activate(before, 'before', start - 1);
    await activate(lower, 'lower');
    await use(lower, start - 1);
    assert.equal((await lifecycleReport())?.trackingSince, '2027-01-03');
    assert.equal((await report('admin', { from: '2027-01-02', to: '2027-01-02' }))?.lifecycle, null);

    now = start + 30 * DAY_MS - 1;
    await activate(inside, 'inside');
    await use(inside, now + 60_000);
    assert.equal((await lifecycleReport())?.matureInstallations, 0);
    now++;
    await activate(upper, 'upper');
    await use(upper, now - 60_000);
    const mature = await lifecycleReport();
    assert.equal(mature?.matureInstallations, 4);
    assert.equal(mature?.activatedWithin30Days, 2);
    assert.equal(mature?.usedWithin30Days, 2);

    // Older builds could leave a frozen client observation date within intake.
    // Its stored total stays fixed while new use still feeds an open receipt cohort.
    const frozenDay = { from: '2027-02-01', to: '2027-02-01' };
    await db
      .insertInto('metrics_desktop_days')
      .values({
        day: frozenDay.from,
        definition_version: 1,
        timezone: 'Europe/Moscow',
        frozen_at: new Date(now),
        launches: 7
      })
      .execute();
    const current = randomUUID();
    await capture(fact(current, new Date(now)));
    const lateLaunch = { ...fact(current, new Date(now - DAY_MS)), kind: 'launch' as const };
    await capture(lateLaunch);
    await capture(lateLaunch);
    await use(current, now - DAY_MS);
    const closed = (await report('admin', frozenDay))?.lifecycle;
    assert.equal(closed?.launches, 7);
    assert.equal(closed?.lateRecords, 1);
    now += 30 * DAY_MS;
    const receiptDay = { from: '2027-02-02', to: '2027-02-02' };
    const open = (await report('admin', receiptDay))?.lifecycle;
    assert.equal(open?.usedWithin30Days, 1);
    assert.equal(open?.lateRecords, 0);

    const history = createMetricsHistoryService({ pool });
    now = start + 90 * DAY_MS + 1;
    await history.scrubVoice(new Date(now - 90 * DAY_MS), new Date(now));
    await capture(fastUpdate);
    assert.equal((await lifecycleReport())?.versionUpdates, 1);
    const updateReceipt = () =>
      db
        .selectFrom('metrics_desktop_facts')
        .select('received_at')
        .where('fact_id', '=', fastUpdate.factId)
        .executeTakeFirst();
    assert.equal(await updateReceipt(), undefined);
    assert.equal((await lifecycleReport())?.versionUpdates, 1);
  }
);

test('a first launch delivered after sign-in enters the cohort of its reported launch', { skip }, async (t) => {
  const { pool, cleanup } = await createTestDatabase(t);
  t.after(cleanup);
  const db = kyselyOn(pool);
  const installation = randomUUID();
  const reported = new Date('2027-01-03T20:55Z');
  const signedIn = new Date('2027-01-03T20:57Z');
  const receipt = new Date('2027-01-03T21:01Z');
  await db
    .updateTable('metrics_desktop_guard')
    .set({ observed_from: new Date(+reported - DAY_MS) })
    .execute();
  await db.insertInto('users').values({ id: 'later-launch', login: 'later-launch', password_hash: 'unused' }).execute();
  await db
    .insertInto('sessions')
    .values({
      id: 'later-launch-session',
      user_id: 'later-launch',
      user_agent: origin['user-agent'],
      created_at: signedIn,
      last_seen_at: signedIn,
      expires_at: new Date(+receipt + DAY_MS)
    })
    .execute();
  const activate = (now: Date) =>
    db.transaction().execute((trx) => recordDesktopActivation(trx, installation, 'later-launch-session', now));
  assert.equal(await activate(signedIn), 'awaiting_launch');
  await writeDesktop(db, (trx) => recordDesktopFact(trx, fact(installation, reported), reported, receipt, addressKey));
  assert.equal(await activate(receipt), 'done');
  const report = createMetricsDesktopService({
    database: () => db,
    staff: { can: async () => true },
    now: () => Date.parse('2027-02-05T12:00Z'),
    acquisition: async () => null,
    release: { latest: async () => ({ status: 'unavailable' }) }
  });
  const cohort = (await report('operator', { from: '2027-01-03', to: '2027-01-03' }))?.lifecycle;
  assert.equal(cohort?.matureInstallations, 1);
  assert.equal(cohort?.activatedWithin30Days, 1);
});

test(
  'Desktop folds expiring facts at 90 days, drops stale retries and freezes the whole date and cohort',
  { skip },
  async (t) => {
    const { pool, cleanup, databaseUrl } = await createTestDatabase(t);
    t.after(cleanup);
    const db = kyselyOn(pool);
    const start = Date.parse('2027-01-03T12:00Z');
    const at = (days: number, ms = 0) => new Date(start + days * DAY_MS + ms);
    let now = +at(0);
    await db
      .updateTable('metrics_desktop_guard')
      .set({ observed_from: at(-3) })
      .execute();
    const ids = [randomUUID(), randomUUID(), randomUUID()];
    const capture = async (input: DesktopLifecycleFact) => {
      assert.equal(
        await writeDesktop(db, (trx) => recordDesktopFact(trx, input, new Date(input.at), new Date(now), addressKey)),
        true
      );
    };
    const [used, tray, late] = ids;
    assert.ok(used && tray && late);
    now = +at(0, -1);
    await capture({ ...fact(used, at(0, -1)), kind: 'launch' });
    await capture({ ...fact(tray, at(0, -1)), kind: 'launch' });
    now = +at(0);
    for (const id of ids) await capture(fact(id, at(0)));
    await db
      .insertInto('users')
      .values({ id: 'desktop-user', login: 'desktop-user', password_hash: 'unused' })
      .execute();
    await db
      .insertInto('sessions')
      .values({
        id: 'desktop-session',
        user_id: 'desktop-user',
        user_agent: origin['user-agent'],
        created_at: at(1),
        last_seen_at: at(1),
        expires_at: at(60)
      })
      .execute();
    assert.equal(
      await db.transaction().execute((trx) => recordDesktopActivation(trx, used, 'desktop-session', at(1))),
      'done'
    );
    assert.equal(
      await db.transaction().execute((trx) => recordDesktopActivation(trx, tray, 'desktop-session', at(30))),
      'unauthenticated'
    );
    const use = (id: string, when: Date, trustedUsage: boolean) =>
      capture({
        ...fact(id, when),
        kind: 'daily_use',
        version: '2.1.0',
        shellVisible: false,
        inCall: false,
        trustedUsage
      });
    now = +at(29);
    await use(used, at(29), true);
    await use(tray, at(29), false);
    now = +at(30);
    await use(tray, at(30), true);
    const update = { ...fact(used, at(23)), kind: 'version_update' as const, version: '2.1.0' };
    await capture(update);
    await capture(update);
    await capture({ ...fact(used, at(24)), kind: 'version_update', version: '2.0.0' });
    const release = createDesktopReleaseService({
      repo: 'test-org/desktop',
      cacheMs: 1000,
      timeoutMs: 1000,
      logger: silent,
      fetch: async () =>
        Response.json({
          tag_name: 'v2.1.0',
          assets: [
            {
              name: 'Desktop-win-x64-setup.exe',
              download_count: 7,
              browser_download_url:
                'https://github.com/test-org/desktop/releases/download/v2.1.0/Desktop-win-x64-setup.exe'
            },
            {
              name: 'Desktop-mac-arm64.dmg',
              download_count: 3,
              browser_download_url: 'https://github.com/test-org/desktop/releases/download/v2.1.0/Desktop-mac-arm64.dmg'
            },
            {
              name: 'latest.yml',
              download_count: 99,
              browser_download_url: 'https://github.com/test-org/desktop/releases/download/v2.1.0/latest.yml'
            }
          ]
        })
    });
    const report = createMetricsDesktopService({
      database: () => db,
      now: () => now,
      staff: {
        can: async (actor, permission) =>
          ROLE_PERMISSIONS[actor === 'admin' ? 'admin' : 'moderator'].includes(permission)
      },
      acquisition: async (_actor, { from, to }) => ({
        ok: true,
        available: true,
        from: from ?? '',
        to: to ?? '',
        trackingSince: '2027-01-03',
        provisional: false,
        pageviews: 20,
        visits: 10,
        sources: [],
        download: { clicks: 4, visits: 4, rate: 0.4 },
        openInBrowser: { clicks: 0, visits: 0, rate: 0 }
      }),
      release
    });
    const query = { from: '2027-01-03', to: '2027-01-27' };
    assert.equal(await report('moderator', query), null);
    const live = await report('admin', query);
    assert.equal(live?.siteDownloadClicks, 4);
    assert.deepEqual(live?.assetDownloads, { version: '2.1.0', count: 10 });
    assert.ok(live?.lifecycle?.days);
    const { days, ...lifecycleTotals } = live.lifecycle;
    assert.equal(days.length, 25);
    assert.equal(days[0]?.date, '2027-01-03');
    assert.equal(days.at(-1)?.date, '2027-01-27');
    for (const field of ['firstLaunches', 'launches', 'versionUpdates'] as const)
      assert.equal(
        days.reduce((total, day) => total + (day[field] ?? 0), 0),
        lifecycleTotals[field]
      );
    assert.deepEqual(lifecycleTotals, {
      trackingSince: '2027-01-03',
      partial: true,
      provisional: true,
      lateRecords: 0,
      firstLaunches: 3,
      launches: 2,
      versionUpdates: 2,
      matureInstallations: 3,
      activatedWithin30Days: 1,
      usedWithin30Days: 1
    });
    assert.equal((await report('admin', { from: '2026-12-29', to: '2026-12-30' }))?.lifecycle, null);
    // A range that starts before tracking: earlier dates are unavailable, not zero.
    const early = (await report('admin', { from: '2027-01-01', to: '2027-01-04' }))?.lifecycle?.days;
    assert.deepEqual(
      early?.map(({ date, launches }) => [date, launches === null]),
      [
        ['2027-01-01', true],
        ['2027-01-02', true],
        ['2027-01-03', false],
        ['2027-01-04', false]
      ]
    );
    await assert.rejects(db.deleteFrom('metrics_desktop_facts').where('installation_id', '=', used).execute(), {
      code: '23514'
    });
    await assert.rejects(db.deleteFrom('metrics_desktop_installations').where('id', '=', used).execute(), {
      code: '23514'
    });

    now = +at(90);
    const history = createMetricsHistoryService({ pool });
    await history.scrubVoice(at(0), new Date(now));
    assert.equal(
      (await db.selectFrom('metrics_desktop_facts').select('received_at').where('received_at', '<', at(0)).execute())
        .length,
      0
    );
    assert.equal(
      (await db.selectFrom('metrics_desktop_facts').select('received_at').where('received_at', '=', at(0)).execute())
        .length,
      3
    );
    const lateLaunch = { ...fact(used, at(0, 1)), kind: 'launch' as const, version: '2.0.0' };
    await capture(lateLaunch);
    await capture(lateLaunch);
    await use(late, at(29), true);
    const reconciled = { ...live?.lifecycle, provisional: false };
    assert.deepEqual((await report('admin', query))?.lifecycle, reconciled);
    assert.deepEqual(
      await db
        .selectFrom('metrics_desktop_installations')
        .select(['first_launch_at', 'last_launch_at', 'last_version'])
        .where('id', '=', used)
        .executeTakeFirst(),
      { first_launch_at: at(0), last_launch_at: at(0), last_version: '2.1.0' }
    );

    await rollBackThrough(databaseUrl, '20261208210000_add_desktop_metrics');
    await assert.rejects(db.deleteFrom('metrics_desktop_facts').where('installation_id', '=', used).execute(), {
      code: '23514'
    });
    await runMigrations({ databaseUrl, logger: silent });
    const savedDay = () =>
      db
        .selectFrom('metrics_desktop_days')
        .select('frozen_at')
        .where('day', '=', new Date('2027-01-03'))
        .executeTakeFirstOrThrow();
    const freezeAt = +at(120, 9 * 60 * 60_000);
    now = freezeAt - 1;
    await history.scrubActivity('2027-02-02', new Date(now));
    assert.equal((await savedDay()).frozen_at, null);
    assert.deepEqual((await report('admin', query))?.lifecycle, reconciled);
    now = freezeAt;
    await history.scrubActivity('2027-02-03', new Date(now));
    assert.deepEqual((await savedDay()).frozen_at, new Date(freezeAt));
    assert.deepEqual(await eraseDesktopMetrics(db, used), { installations: 1 });
    assert.deepEqual(await eraseDesktopMetrics(db, used), { installations: 0 });
    await capture({ ...fact(used, new Date(now)), kind: 'launch' });
    assert.equal(
      await db.selectFrom('metrics_desktop_installations').selectAll().where('id', '=', used).executeTakeFirst(),
      undefined
    );
    assert.deepEqual(await db.selectFrom('metrics_desktop_activations').selectAll().execute(), []);
    assert.deepEqual(
      await db.selectFrom('metrics_desktop_facts').selectAll().where('installation_id', '=', used).execute(),
      []
    );
    assert.deepEqual((await report('admin', query))?.lifecycle, reconciled);
  }
);
