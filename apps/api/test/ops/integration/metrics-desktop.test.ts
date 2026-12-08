import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { Pool } from 'pg';
import { ROLE_PERMISSIONS } from '@voiceroom/shared/contracts/staff';
import type { DesktopLifecycleFact } from '@voiceroom/shared/contracts/desktop-telemetry';
import { DAY_MS } from '../../../src/domains/admin/metrics-calendar.policy.ts';
import {
  eraseDesktopMetrics,
  recordDesktopActivation,
  recordDesktopFact,
  writeDesktop
} from '../../../src/domains/admin/metrics-desktop.repository.ts';
import { createMetricsDesktopService } from '../../../src/domains/admin/metrics-desktop.service.ts';
import { createMetricsHistoryService } from '../../../src/domains/admin/metrics-history.service.ts';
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
const fact = (installationId: string, at: Date) => ({
  installationId,
  at: at.toISOString(),
  factId: randomUUID(),
  kind: 'first_launch' as const,
  platform: 'win32' as const,
  arch: 'x64' as const,
  version: '2.0.0'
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
    assert.equal((await send(lifecycle, { ...first, version: 'https://example.test/a' })).status, 400);
    assert.equal((await send(lifecycle, { ...first, arch: 'mystery' })).status, 400);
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
      'shell_visible',
      'trusted_usage',
      'version'
    ]);
    assert.deepEqual(await db.selectFrom('metrics_guest_sightings').selectAll().execute(), []);

    const payload = { installationId: first.installationId };
    assert.equal((await send(activation, { ...payload, accountId: firstAccount.id }, cookie)).status, 400);
    assert.equal((await send(activation, payload)).status, 401);
    assert.equal((await send(activation, payload, cookie, { ...origin, origin: 'https://other.test' })).status, 403);
    assert.equal((await send(activation, payload, cookie, { ...origin, 'user-agent': 'Chrome/100' })).status, 403);
    assert.equal(
      (await send(activation, payload, await registerAccount(socketPath, 'desktop-browser-session'))).status,
      401
    );
    assert.equal((await send(activation, payload, cookie)).status, 200);
    assert.equal((await send(activation, payload, cookie)).status, 200);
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

test(
  'Desktop reports mature installation cohorts and preserves frozen totals at the exact 90-day cutoff',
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
        await writeDesktop(db, (trx) => recordDesktopFact(trx, input, new Date(input.at), new Date(now))),
        true
      );
    };
    for (const id of ids) await capture(fact(id, at(0)));
    const [used, tray, late] = ids;
    assert.ok(used && tray && late);
    await capture({ ...fact(used, at(0, -1)), kind: 'launch' });
    await capture({ ...fact(tray, at(0, -1)), kind: 'launch' });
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
    assert.ok(
      await db
        .transaction()
        .execute((trx) => recordDesktopActivation(trx, used, 'desktop-user', 'desktop-session', at(1)))
    );
    assert.equal(
      await db
        .transaction()
        .execute((trx) => recordDesktopActivation(trx, tray, 'desktop-user', 'desktop-session', at(30))),
      false
    );
    now = +at(30);
    const use = (id: string, when: Date, trustedUsage: boolean) =>
      capture({
        ...fact(id, when),
        kind: 'daily_use',
        version: '2.1.0',
        shellVisible: false,
        inCall: false,
        trustedUsage
      });
    await use(used, at(29), true);
    await use(tray, at(29), false);
    await use(tray, at(30), true);
    const update = { ...fact(used, at(10)), kind: 'version_update' as const, version: '2.1.0' };
    await capture(update);
    await capture(update);
    await capture({ ...fact(used, at(7)), kind: 'version_update', version: '2.0.1' });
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
    const query = { from: '2027-01-03', to: '2027-01-13' };
    assert.equal(await report('moderator', query), null);
    const live = await report('admin', query);
    assert.equal(live?.siteDownloadClicks, 4);
    assert.deepEqual(live?.assetDownloads, { version: '2.1.0', count: 10 });
    assert.deepEqual(live?.lifecycle, {
      trackingSince: '2026-12-31',
      partial: false,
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
      (await db.selectFrom('metrics_desktop_facts').select('at').where('at', '<', at(0)).execute()).length,
      0
    );
    assert.equal(
      (await db.selectFrom('metrics_desktop_facts').select('at').where('at', '=', at(0)).execute()).length,
      3
    );
    const lateLaunch = { ...fact(used, at(0, 1)), kind: 'launch' as const, version: '2.0.0' };
    await capture(lateLaunch);
    await capture(lateLaunch);
    await use(late, at(29), true);
    assert.deepEqual((await report('admin', query))?.lifecycle, {
      ...live?.lifecycle,
      partial: true,
      provisional: false,
      lateRecords: 2
    });
    assert.deepEqual(
      await db
        .selectFrom('metrics_desktop_installations')
        .select(['first_launch_at', 'last_launch_at', 'last_version'])
        .where('id', '=', used)
        .executeTakeFirst(),
      { first_launch_at: at(0), last_launch_at: at(0, 1), last_version: '2.1.0' }
    );

    await rollBackThrough(databaseUrl, '20261208210000_add_desktop_metrics');
    await assert.rejects(db.deleteFrom('metrics_desktop_facts').where('installation_id', '=', used).execute(), {
      code: '23514'
    });
    await runMigrations({ databaseUrl, logger: silent });
    now = +at(101);
    await history.scrubActivity('2027-01-14', new Date(now));
    assert.deepEqual(await eraseDesktopMetrics(db, used), { installations: 1 });
    assert.deepEqual(await eraseDesktopMetrics(db, used), { installations: 0 });
    await capture({ ...fact(used, at(101)), kind: 'launch' });
    assert.equal(
      await db.selectFrom('metrics_desktop_installations').selectAll().where('id', '=', used).executeTakeFirst(),
      undefined
    );
    assert.deepEqual(await db.selectFrom('metrics_desktop_activations').selectAll().execute(), []);
    assert.deepEqual(
      await db.selectFrom('metrics_desktop_facts').selectAll().where('installation_id', '=', used).execute(),
      []
    );
    assert.deepEqual((await report('admin', query))?.lifecycle, {
      ...live?.lifecycle,
      partial: true,
      provisional: false,
      lateRecords: 2
    });
  }
);
