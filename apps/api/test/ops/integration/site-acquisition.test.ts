import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { Pool } from 'pg';
import { AcquisitionReport } from '@voiceroom/shared/contracts/metrics';
import { calendarDate, DAY_MS, moscowDay } from '../../../src/domains/admin/metrics-calendar.policy.ts';
import { registerAccount, request, startApiServer } from '../../fakes/server-process.ts';
import { staffCookie } from '../../staff-session.ts';

const endpoint = process.env.TEST_UMAMI_ORIGIN;
const ownerUrl = process.env.TEST_UMAMI_DATABASE_URL;
const readerUrl = process.env.TEST_UMAMI_READER_DATABASE_URL;
const skip = !process.env.TEST_DATABASE_URL || !endpoint || !ownerUrl || !readerUrl;

test(
  'pinned Umami stores only approved acquisition fields and the purge preserves staff totals',
  { skip },
  async (t) => {
    const website = randomUUID();
    const old = new Date(Date.now() - 91 * DAY_MS);
    const boundary = new Date(Date.now() - 90 * DAY_MS + 2 * 60_000);
    const owner = new Pool({ connectionString: ownerUrl });
    const reader = new Pool({ connectionString: readerUrl });
    let fixtureInstalled = false;
    t.after(async () => {
      try {
        if (fixtureInstalled) {
          await owner.query('RESET ROLE');
          await owner.query('GRANT SELECT ON voice_room_analytics.acquisition TO umami_reader');
          await owner.query('SELECT voice_room_analytics.purge()');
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
        await Promise.all([reader.end(), owner.end()]);
      }
    });
    await owner.query(readFileSync(new URL('../../../../../config/umami/acquisition.sql', import.meta.url), 'utf8'));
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
    await assert.rejects(reader.query('SELECT voice_room_analytics.purge()'), /permission denied/);
    const report = async () => {
      const from = calendarDate(moscowDay(old.getTime()));
      const result = await request(
        socketPath,
        { pathname: `/api/admin/metrics/acquisition?from=${from}`, cookie },
        AcquisitionReport
      );
      assert.equal(result.headers['cache-control'], 'no-store');
      assert.ok(result.body.available);
      return result.body;
    };
    const first = await report();
    assert.equal(first.pageviews, 2);
    assert.equal(first.visits, 2);
    assert.deepEqual(first.download, { clicks: 2, visits: 1, rate: 0.5 });
    assert.deepEqual(first.openInBrowser, { clicks: 1, visits: 1, rate: 0.5 });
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
    await owner.query('SET ROLE umami_retention');
    await owner.query('SELECT voice_room_analytics.purge()');
    await owner.query('SELECT voice_room_analytics.purge()');
    await owner.query('RESET ROLE');
    assert.deepEqual(
      (await owner.query<{ tag: string }>('SELECT tag FROM website_event WHERE website_id = $1', [website])).rows,
      [{ tag: 'direct' }]
    );
    assert.equal((await owner.query('SELECT 1 FROM session WHERE session_id = $1', [orphan])).rowCount, 0);
    assert.equal((await owner.query('SELECT 1 FROM session WHERE session_id = $1', [withinWindow])).rowCount, 1);
    assert.deepEqual(await report(), first);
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
