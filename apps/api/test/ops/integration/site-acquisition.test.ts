import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { Pool } from 'pg';
import { AcquisitionReport } from '@voiceroom/shared/contracts/metrics';
import { createApiRuntime } from '../../../src/app/api-runtime.ts';
import { calendarDate, DAY_MS, moscowDay, moscowMidnight } from '../../../src/domains/admin/metrics-calendar.policy.ts';
import { runMigrations } from '../../../src/lib/migrate.ts';
import { createSiteAcquisitionService } from '../../../src/domains/admin/site-acquisition.service.ts';
import type { AcquisitionDatabase } from '../../../src/domains/admin/site-acquisition.repository.ts';
import { createKysely, kyselyOn } from '../../../src/platform/db/kysely.ts';
import { createTestDatabase } from '../../db-harness.ts';
import { registerAccount, request, startApiServer } from '../../fakes/server-process.ts';
import { rollBackThrough } from '../../migration-steps.ts';
import { staffCookie } from '../../staff-session.ts';

const endpoint = process.env.TEST_UMAMI_ORIGIN;
const ownerUrl = process.env.TEST_UMAMI_DATABASE_URL;
const readerUrl = process.env.TEST_UMAMI_READER_DATABASE_URL;
const retentionUrl = process.env.TEST_UMAMI_RETENTION_DATABASE_URL;
const skip = !process.env.TEST_DATABASE_URL || !endpoint || !ownerUrl || !readerUrl || !retentionUrl;
const acquisitionSql = new URL('../../../../../config/umami/acquisition.sql', import.meta.url);
const retentionSql = new URL('../../../../../config/umami/retain.sql', import.meta.url);

test(
  'acquisition SQL installs and upgrades in place while preserving a frozen day',
  {
    skip: !process.env.TEST_DATABASE_URL || !ownerUrl
  },
  async (t) => {
    for (const upgrading of [false, true]) {
      const { pool, cleanup } = await createTestDatabase(t, { empty: true });
      t.after(cleanup);
      const website = randomUUID();
      const sql = readFileSync(acquisitionSql, 'utf8');
      await pool.query(`
      CREATE TABLE website_event (
        event_id uuid PRIMARY KEY, website_id uuid NOT NULL, visit_id uuid NOT NULL,
        created_at timestamptz NOT NULL, event_type int NOT NULL, event_name text, tag text
      );
      CREATE TABLE metrics_site_collection_transitions (at timestamptz NOT NULL, enabled boolean NOT NULL);
    `);
      const old = '2026-01-01';
      const date = '2026-01-02';
      const db = createKysely<AcquisitionDatabase>(pool);
      const acquisition = createSiteAcquisitionService(
        { can: async () => true },
        () => db,
        () => kyselyOn(pool),
        () => Date.parse('2026-01-03T00:00:00Z')
      );
      if (upgrading) {
        // The preceding schema's published column order and its frozen table.
        await pool.query(`
        CREATE SCHEMA voice_room_analytics;
        CREATE TABLE voice_room_analytics.site (
          singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
          website_id uuid NOT NULL UNIQUE,
          tracking_since date NOT NULL
        );
        CREATE TABLE voice_room_analytics.frozen_day (
          day date PRIMARY KEY, calculated_at timestamptz NOT NULL DEFAULT current_timestamp
        );
        CREATE TABLE voice_room_analytics.frozen_acquisition (
          day date NOT NULL REFERENCES voice_room_analytics.frozen_day (day),
          source text NOT NULL,
          pageviews bigint NOT NULL, visits bigint NOT NULL,
          download_clicks bigint NOT NULL, download_visits bigint NOT NULL,
          browser_clicks bigint NOT NULL, browser_visits bigint NOT NULL,
          PRIMARY KEY (day, source)
        );
        CREATE VIEW voice_room_analytics.coverage AS
        SELECT tracking_since::text AS tracking_since FROM voice_room_analytics.site;
        CREATE VIEW voice_room_analytics.live_acquisition AS
        SELECT * FROM voice_room_analytics.frozen_acquisition WHERE false;
        CREATE VIEW voice_room_analytics.acquisition AS
        SELECT * FROM voice_room_analytics.frozen_acquisition
        UNION ALL SELECT * FROM voice_room_analytics.live_acquisition;
        INSERT INTO voice_room_analytics.frozen_day (day) VALUES ('2026-01-01');
        INSERT INTO voice_room_analytics.frozen_acquisition VALUES ('2026-01-01', 'direct', 4, 3, 2, 1, 0, 0);
      `);
        await pool.query('INSERT INTO voice_room_analytics.site (website_id, tracking_since) VALUES ($1, $2)', [
          website,
          old
        ]);
        const oldReport = await acquisition('staff', { from: old, to: date });
        assert.ok(oldReport?.available);
        assert.equal(oldReport.pageviews, 4);
        assert.equal(oldReport.createRoom, undefined);
        assert.equal(oldReport.days?.[0]?.createRoomClicks, undefined);
      }
      await pool.query(sql);
      if (!upgrading) {
        await pool.query('INSERT INTO voice_room_analytics.site (website_id, tracking_since) VALUES ($1, $2)', [
          website,
          old
        ]);
      }
      const visit = randomUUID();
      await pool.query(
        `
      INSERT INTO website_event VALUES
        ($1, $4, $5, '2026-01-01T22:00:00Z', 1, NULL, 'search'),
        ($2, $4, $5, '2026-01-01T22:01:00Z', 2, 'create_room', 'other'),
        ($3, $4, $5, '2026-01-01T22:02:00Z', 2, 'create_room', 'other')
    `,
        [randomUUID(), randomUUID(), randomUUID(), website, visit]
      );
      const liveReport = await acquisition('staff', { from: old, to: date });
      assert.ok(liveReport?.available);
      assert.deepEqual(liveReport.createRoom, { clicks: 2, visits: 1, rate: upgrading ? 0.25 : 1 });
      assert.equal(liveReport.days?.[0]?.createRoomClicks, upgrading ? 0 : null);
      assert.equal(liveReport.days?.[1]?.createRoomClicks, 2);
      assert.equal(liveReport.sources.find(({ source }) => source === 'search')?.visits, 1);
      const frozen = await pool.query<{ frozen: boolean }>(
        "SELECT voice_room_analytics.retention_batch('2026-12-01T00:00:00Z') AS frozen"
      );
      assert.equal(frozen.rows[0]?.frozen, true);
      await pool.query('DELETE FROM website_event');
      await pool.query(sql);
      assert.deepEqual(await acquisition('staff', { from: old, to: date }), liveReport);
    }
  }
);

test(
  'API startup and shutdown persist site collection transitions through rollback',
  { skip: !process.env.TEST_DATABASE_URL },
  async (t) => {
    const { databaseUrl, pool, cleanup } = await createTestDatabase(t);
    t.after(cleanup);
    const transitions = async () =>
      (
        await pool.query<{ enabled: boolean }>('SELECT enabled FROM metrics_site_collection_transitions ORDER BY at')
      ).rows.map(({ enabled }) => enabled);
    const config = {
      NODE_ENV: 'test',
      SITE_ANALYTICS_ORIGIN: 'https://site.test',
      UMAMI_WEBSITE_ID: randomUUID(),
      UMAMI_INTERNAL_ORIGIN: 'http://127.0.0.1:3033'
    };
    for (const expected of [[false], [false, true], [false, true, false]]) {
      const enabled = expected.at(-1);
      const runtime = createApiRuntime({ env: { ...config, SITE_ANALYTICS_ENABLED: String(enabled) } });
      runtime.services.connect({ databaseUrl });
      const app = runtime.createApp();
      try {
        await app.ready();
        assert.deepEqual(await transitions(), expected);
      } finally {
        await app.close();
        await runtime.closeStores();
      }
    }
    assert.deepEqual(await transitions(), [false, true, false]);
    await rollBackThrough(databaseUrl, '20261208220000_record_site_collection_status');
    assert.deepEqual(await transitions(), [false, true, false]);
    await runMigrations({ databaseUrl, logger: { log() {}, info() {}, warn() {}, error() {} } });
    assert.deepEqual(await transitions(), [false, true, false]);
  }
);

test(
  'pinned Umami stores only approved acquisition fields and the purge preserves staff totals',
  { skip },
  async (t) => {
    const website = randomUUID();
    const old = new Date(moscowMidnight(moscowDay(Date.now() - 91 * DAY_MS)) + 3 * 60_000);
    const boundary = new Date(Date.now() - 90 * DAY_MS + 2 * 60_000);
    const owner = new Pool({ connectionString: ownerUrl });
    const reader = new Pool({ connectionString: readerUrl });
    const retention = new Pool({ connectionString: retentionUrl });
    let fixtureInstalled = false;
    t.after(async () => {
      try {
        if (fixtureInstalled) {
          await owner.query('GRANT SELECT ON voice_room_analytics.acquisition TO umami_reader');
          await retention.query(readFileSync(retentionSql, 'utf8'));
          await owner.query('DELETE FROM website_event WHERE website_id = $1', [website]);
          await owner.query('DELETE FROM session WHERE website_id = $1', [website]);
          await owner.query('DELETE FROM voice_room_analytics.site WHERE website_id = $1', [website]);
          await owner.query('DELETE FROM website WHERE website_id = $1', [website]);
          await owner.query('DELETE FROM voice_room_analytics.frozen_acquisition WHERE day = $1', [
            calendarDate(moscowDay(old.getTime()))
          ]);
          await owner.query('DELETE FROM voice_room_analytics.frozen_day WHERE day = $1', [
            calendarDate(moscowDay(old.getTime()))
          ]);
        }
      } finally {
        await Promise.all([reader.end(), retention.end(), owner.end()]);
      }
    });
    await owner.query(readFileSync(acquisitionSql, 'utf8'));
    assert.equal(
      (await owner.query('SELECT 1 FROM voice_room_analytics.site')).rowCount,
      0,
      'use a disposable Umami database'
    );
    await owner.query('INSERT INTO website (website_id, name) VALUES ($1, $2)', [website, 'Synthetic acquisition']);
    await owner.query(`INSERT INTO voice_room_analytics.site (website_id, tracking_since) VALUES ($1, $2::date)`, [
      website,
      calendarDate(moscowDay(old.getTime()))
    ]);
    fixtureInstalled = true;
    const origin = 'https://site.test';
    const { databaseUrl, socketPath, beforeCleanup, logs } = await startApiServer(t, {
      prefix: 'site-acquisition-',
      env: {
        SITE_ANALYTICS_ENABLED: 'true',
        SITE_ANALYTICS_ORIGIN: origin,
        UMAMI_WEBSITE_ID: website,
        UMAMI_INTERNAL_ORIGIN: endpoint ?? '',
        UMAMI_READER_DATABASE_URL: readerUrl ?? ''
      }
    });
    const appDb = new Pool({ connectionString: databaseUrl });
    beforeCleanup(() => appDb.end());
    const siteCookie = await registerAccount(socketPath, 'operator');
    await appDb.query(`UPDATE users SET staff_role = 'admin' WHERE login = 'operator'`);
    const cookie = await staffCookie(socketPath, siteCookie);
    const visit = randomUUID();
    const event = { page: '/download', source: 'search', event: 'pageview', visit };
    const collect = (body: unknown, headers: Record<string, string> = {}) =>
      request(socketPath, {
        method: 'POST',
        pathname: '/site-analytics/collect',
        body,
        headers: { Origin: origin, ...headers }
      });
    for (const header of [{ DNT: '1' }, { 'Sec-GPC': '1' }]) {
      assert.equal((await collect(event, header)).status, 204);
    }
    assert.equal((await collect(event, { Origin: 'https://elsewhere.test' })).status, 403);
    assert.equal((await collect({ ...event, page: '/download?key=private#token' })).status, 400);
    assert.equal((await collect({ ...event, page: '/r/private-room' })).status, 400);
    assert.equal((await collect({ ...event, source: 'https://ref.test/private' })).status, 400);
    assert.equal((await collect({ ...event, event: 'identify' })).status, 400);
    assert.equal((await owner.query('SELECT 1 FROM website_event WHERE website_id = $1', [website])).rowCount, 0);

    for (const payload of [
      { ...event, screen: 'private', referrer: 'https://ref.test/private', id: 'account-secret' },
      { ...event, event: 'download' },
      { ...event, event: 'download' },
      { ...event, event: 'open_in_browser' },
      { ...event, page: '/', event: 'create_room' },
      { ...event, page: '/screen-sharing', event: 'create_room' },
      { ...event, source: 'direct', visit: randomUUID() }
    ]) {
      const result = await collect(payload, {
        'User-Agent': 'Unique test browser',
        Referer: 'https://site.test/private'
      });
      assert.equal(result.status, 204, JSON.stringify(result.body) + logs.stderr);
      assert.deepEqual(result.setCookie, []);
    }

    const persisted = await owner.query<{ table_name: string; fields: string[] }>(
      `SELECT 'event' AS table_name, array_agg(DISTINCT key ORDER BY key) AS fields
     FROM website_event event, jsonb_each(to_jsonb(event))
     WHERE website_id = $1 AND value NOT IN ('null'::jsonb, '""'::jsonb)
     UNION ALL
     SELECT 'session', array_agg(DISTINCT key ORDER BY key)
     FROM session, jsonb_each(to_jsonb(session))
     WHERE website_id = $1 AND value NOT IN ('null'::jsonb, '""'::jsonb)`,
      [website]
    );
    assert.deepEqual(persisted.rows, [
      {
        table_name: 'event',
        fields: [
          'created_at',
          'event_id',
          'event_name',
          'event_type',
          'hostname',
          'session_id',
          'tag',
          'url_path',
          'visit_id',
          'website_id'
        ]
      },
      { table_name: 'session', fields: ['created_at', 'session_id', 'website_id'] }
    ]);
    await assert.rejects(reader.query('SELECT * FROM public.website_event'), /permission denied/);
    await assert.rejects(reader.query(readFileSync(retentionSql, 'utf8')), /permission denied/);
    await assert.rejects(retention.query('SELECT * FROM public.website_event'), /permission denied/);
    const from = calendarDate(moscowDay(old.getTime()));
    const report = async (range = `from=${from}`) => {
      const result = await request(
        socketPath,
        { pathname: `/api/admin/metrics/acquisition?${range}`, cookie },
        AcquisitionReport
      );
      assert.equal(result.headers['cache-control'], 'no-store');
      return result.body;
    };
    const first = await report();
    assert.ok(first.available);
    assert.equal(first.coveredDays, 1);
    assert.equal(first.partial, true);
    assert.equal(first.pageviews, 2);
    assert.equal(first.visits, 2);
    assert.ok(first.days);
    const sum = (key: 'pageviews' | 'visits' | 'downloadClicks' | 'browserClicks') =>
      first.days?.reduce((total, day) => total + (day[key] ?? 0), 0);
    assert.equal(first.days[0]?.date, first.from);
    assert.equal(first.days.at(-1)?.date, first.to);
    assert.equal(first.days.length, moscowDay(Date.parse(first.to)) - moscowDay(Date.parse(first.from)) + 1);
    assert.equal(sum('pageviews'), first.pageviews);
    assert.equal(sum('visits'), first.visits);
    assert.equal(sum('downloadClicks'), first.download.clicks);
    assert.equal(sum('browserClicks'), first.openInBrowser.clicks);
    assert.equal(first.days.at(-1)?.visits, 2);
    assert.ok(first.days.slice(0, -1).every((day) => day.visits === null));
    assert.deepEqual(first.download, { clicks: 2, visits: 1, rate: 0.5 });
    assert.deepEqual(first.openInBrowser, { clicks: 1, visits: 1, rate: 0.5 });
    assert.deepEqual(first.createRoom, { clicks: 2, visits: 1, rate: 0.5 });
    assert.deepEqual(
      first.sources.filter(({ visits }) => visits > 0),
      [
        { source: 'direct', visits: 1 },
        { source: 'search', visits: 1 }
      ]
    );

    await owner.query('UPDATE website_event SET created_at = $1 WHERE website_id = $2 AND tag = $3', [
      old,
      website,
      'search'
    ]);
    const gap = calendarDate(moscowDay(old.getTime()) + 1);
    assert.deepEqual(await report(`from=${gap}&to=${gap}`), { ok: true, available: false });
    const midnight = moscowMidnight(moscowDay(+old));
    const enabledAt = new Date(midnight + 60_000);
    await appDb.query('INSERT INTO metrics_site_collection_transitions (at, enabled) VALUES ($1, true), ($2, false)', [
      enabledAt,
      new Date(+enabledAt + 5 * 60_000)
    ]);
    const short = await report(`from=${from}&to=${from}`);
    assert.ok(short.available);
    assert.equal(short.coveredDays, 1);
    assert.equal(short.partial, true);
    assert.equal(short.visits, 1);
    await appDb.query('UPDATE metrics_site_collection_transitions SET at = $1 WHERE at = $2', [
      new Date(midnight),
      enabledAt
    ]);
    await appDb.query('UPDATE metrics_site_collection_transitions SET at = $1 WHERE at = $2', [
      new Date(midnight + DAY_MS),
      new Date(+enabledAt + 5 * 60_000)
    ]);
    const observed = await report(`from=${from}&to=${from}`);
    assert.ok(observed.available);
    assert.equal(observed.partial, false);
    assert.equal(observed.visits, 1);
    const mixed = await report();
    assert.ok(mixed.available);
    assert.equal(mixed.coveredDays, 2);
    assert.equal(mixed.days?.filter((day) => day.visits !== null).length, 2);
    assert.equal(mixed.partial, true);
    await owner.query(
      `UPDATE session SET created_at = $1 WHERE session_id IN (SELECT session_id FROM website_event WHERE website_id = $2 AND tag = $3)`,
      [old, website, 'search']
    );
    const orphan = randomUUID();
    const withinWindow = randomUUID();
    await owner.query('INSERT INTO session (session_id, website_id, created_at) VALUES ($1, $2, $3), ($4, $2, $5)', [
      orphan,
      website,
      old,
      withinWindow,
      boundary
    ]);
    await assert.rejects(
      owner.query('DELETE FROM website_event WHERE website_id = $1 AND tag = $2', [website, 'search']),
      /Freeze Umami acquisition/
    );
    await retention.query(readFileSync(retentionSql, 'utf8'));
    await retention.query(readFileSync(retentionSql, 'utf8'));
    assert.deepEqual(
      (await owner.query<{ tag: string }>('SELECT tag FROM website_event WHERE website_id = $1', [website])).rows,
      [{ tag: 'direct' }]
    );
    assert.equal((await owner.query('SELECT 1 FROM session WHERE session_id = $1', [orphan])).rowCount, 0);
    assert.equal((await owner.query('SELECT 1 FROM session WHERE session_id = $1', [withinWindow])).rowCount, 1);
    assert.deepEqual(await report(), mixed);
    await owner.query('REVOKE SELECT ON voice_room_analytics.acquisition FROM umami_reader');
    const unavailable = await request(
      socketPath,
      { pathname: '/api/admin/metrics/acquisition', cookie },
      AcquisitionReport
    );
    assert.deepEqual(unavailable.body, { ok: true, available: false });
    await owner.query('GRANT SELECT ON voice_room_analytics.acquisition TO umami_reader');
  }
);

test(
  'PostgreSQL alone resumes bounded retention after a failed batch without blocking new events',
  {
    skip: !ownerUrl || !retentionUrl
  },
  async () => {
    const owner = new Pool({ connectionString: ownerUrl });
    const retention = new Pool({ connectionString: retentionUrl });
    const website = randomUUID();
    const session = randomUUID();
    const old = new Date(Date.now() - 93 * DAY_MS);
    const next = new Date(old.getTime() + DAY_MS);
    const days = [old, next].map((at) => calendarDate(moscowDay(at.getTime())));
    const purge = readFileSync(retentionSql, 'utf8');
    const blocker = await owner.connect();
    const runner = await retention.connect();
    try {
      await owner.query(readFileSync(acquisitionSql, 'utf8'));
      await owner.query('INSERT INTO website (website_id, name) VALUES ($1, $2)', [website, 'Synthetic backlog']);
      await owner.query('INSERT INTO voice_room_analytics.site (website_id, tracking_since) VALUES ($1, $2)', [
        website,
        days[0]
      ]);
      await owner.query('INSERT INTO session (session_id, website_id, created_at) VALUES ($1, $2, $3)', [
        session,
        website,
        old
      ]);
      await owner.query(
        `INSERT INTO website_event (event_id, website_id, session_id, visit_id, url_path, created_at)
       SELECT gen_random_uuid(), $1, $2, gen_random_uuid(), '/',
         CASE WHEN n <= 3000 THEN $3::timestamptz ELSE $4::timestamptz END
       FROM generate_series(1, 6000) n`,
        [website, session, old, next]
      );
      await owner.query(
        `INSERT INTO event_data (event_data_id, website_id, website_event_id, data_key, data_type)
       SELECT gen_random_uuid(), $1, event_id, 'synthetic', 1 FROM website_event WHERE website_id = $1 LIMIT 1`,
        [website]
      );
      await owner.query(
        `INSERT INTO session_data (session_data_id, website_id, session_id, data_key, data_type)
       VALUES (gen_random_uuid(), $1, $2, 'synthetic', 1)`,
        [website, session]
      );
      await owner.query("INSERT INTO session_link (website_id, session_id, distinct_id) VALUES ($1, $2, 'synthetic')", [
        website,
        session
      ]);
      await owner.query('ANALYZE website_event');
      await owner.query(`
      CREATE TABLE voice_room_analytics.test_freezes (day date, xid xid8);
      CREATE TABLE voice_room_analytics.test_deletes (rows integer);
      CREATE FUNCTION voice_room_analytics.test_freeze() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        INSERT INTO voice_room_analytics.test_freezes VALUES (NEW.day, pg_current_xact_id());
        RETURN NEW;
      END $$;
      CREATE TRIGGER test_acquisition_freeze AFTER INSERT ON voice_room_analytics.frozen_day
      FOR EACH ROW EXECUTE FUNCTION voice_room_analytics.test_freeze();
      CREATE FUNCTION voice_room_analytics.test_delete() RETURNS trigger LANGUAGE plpgsql AS $$
      DECLARE
        deleted_rows integer := (SELECT count(*) FROM removed);
      BEGIN
        IF deleted_rows = 0 THEN RETURN NULL; END IF;
        IF EXISTS (SELECT 1 FROM voice_room_analytics.test_deletes) THEN
          RAISE EXCEPTION 'synthetic retention interruption';
        END IF;
        PERFORM pg_advisory_xact_lock(827534);
        INSERT INTO voice_room_analytics.test_deletes VALUES (deleted_rows);
        RETURN NULL;
      END $$;
      CREATE TRIGGER test_acquisition_delete AFTER DELETE ON website_event
      REFERENCING OLD TABLE AS removed FOR EACH STATEMENT
      EXECUTE FUNCTION voice_room_analytics.test_delete();
    `);
      await blocker.query('SELECT pg_advisory_lock(827534)');
      const pid = (await runner.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]?.pid;
      const interrupted = assert.rejects(runner.query(purge), /synthetic retention interruption/);
      try {
        let waiting = false;
        for (let attempt = 0; attempt < 200; attempt += 1) {
          const locks = await owner.query<{ waiting: number }>(
            "SELECT 1 AS waiting FROM pg_locks WHERE locktype = 'advisory' AND pid = $1 AND NOT granted",
            [pid]
          );
          if (locks.rowCount) {
            waiting = true;
            break;
          }
          await delay(50);
        }
        assert.ok(waiting, 'the purge must reach the paused delete batch');
        const freezeCount = await owner.query<{ days: number; transactions: number }>(
          'SELECT count(*)::int AS days, count(DISTINCT xid)::int AS transactions FROM voice_room_analytics.test_freezes'
        );
        assert.deepEqual(freezeCount.rows, [{ days: 2, transactions: 2 }]);
        await blocker.query("SET lock_timeout = '1s'");
        await blocker.query(
          `INSERT INTO website_event (event_id, website_id, session_id, visit_id, url_path)
               VALUES (gen_random_uuid(), $1, gen_random_uuid(), gen_random_uuid(), '/')`,
          [website]
        );
      } finally {
        await blocker.query('SELECT pg_advisory_unlock(827534)');
        await interrupted;
      }

      assert.deepEqual(
        (await owner.query<{ rows: number }>('SELECT rows FROM voice_room_analytics.test_deletes')).rows,
        [{ rows: 5000 }]
      );
      const remaining = () =>
        owner.query('SELECT 1 FROM website_event WHERE website_id = $1 AND created_at <= $2', [website, next]);
      assert.equal((await remaining()).rowCount, 1000);
      await owner.query('DROP TRIGGER test_acquisition_delete ON website_event');
      await runner.query(purge);
      assert.equal((await remaining()).rowCount, 0);
      assert.equal((await owner.query('SELECT 1 FROM website_event WHERE website_id = $1', [website])).rowCount, 1);
      assert.equal((await owner.query('SELECT 1 FROM session WHERE session_id = $1', [session])).rowCount, 0);
      assert.equal(
        (
          await owner.query(
            `SELECT 1 FROM event_data WHERE website_id = $1
         UNION ALL SELECT 1 FROM session_data WHERE website_id = $1
         UNION ALL SELECT 1 FROM session_link WHERE website_id = $1`,
            [website]
          )
        ).rowCount,
        0
      );
      const frozen = await owner.query<{ pageviews: string; visits: string }>(
        'SELECT pageviews, visits FROM voice_room_analytics.frozen_acquisition WHERE day = ANY($1::date[]) ORDER BY day',
        [days]
      );
      assert.deepEqual(frozen.rows, [
        { pageviews: '3000', visits: '3000' },
        { pageviews: '3000', visits: '3000' }
      ]);
      await runner.query(purge);
    } finally {
      blocker.release();
      runner.release();
      try {
        await owner.query(`
        DROP TRIGGER IF EXISTS test_acquisition_delete ON website_event;
        DROP TRIGGER IF EXISTS test_acquisition_freeze ON voice_room_analytics.frozen_day;
        DROP FUNCTION IF EXISTS voice_room_analytics.test_delete();
        DROP FUNCTION IF EXISTS voice_room_analytics.test_freeze();
        DROP TABLE IF EXISTS voice_room_analytics.test_deletes, voice_room_analytics.test_freezes;
      `);
        if ((await owner.query('SELECT 1 FROM voice_room_analytics.site WHERE website_id = $1', [website])).rowCount) {
          await owner.query(purge);
        }
        await owner.query('DELETE FROM website_event WHERE website_id = $1', [website]);
        await owner.query('DELETE FROM session WHERE website_id = $1', [website]);
        await owner.query('DELETE FROM voice_room_analytics.site WHERE website_id = $1', [website]);
        await owner.query('DELETE FROM website WHERE website_id = $1', [website]);
        await owner.query('DELETE FROM voice_room_analytics.frozen_acquisition WHERE day = ANY($1::date[])', [days]);
        await owner.query('DELETE FROM voice_room_analytics.frozen_day WHERE day = ANY($1::date[])', [days]);
      } finally {
        await Promise.all([retention.end(), owner.end()]);
      }
    }
  }
);
