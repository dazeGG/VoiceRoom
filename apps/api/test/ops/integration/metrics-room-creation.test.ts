import assert from 'node:assert/strict';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { Pool } from 'pg';
import { RoomCreationReport } from '@voiceroom/shared/contracts/metrics';
import { ROOM_CREATION_BUTTONS } from '@voiceroom/shared/contracts/rooms';
import { calendarDate, moscowDay } from '../../../src/domains/admin/metrics-calendar.policy.ts';
import { runMigrations } from '../../../src/lib/migrate.ts';
import { registerAccount, request, startApiServer } from '../../fakes/server-process.ts';
import { rollBackThrough } from '../../migration-steps.ts';
import { staffCookie } from '../../staff-session.ts';

test(
  'room creation counts accepted requests by button, creator and room type without delaying creation',
  {
    skip: !process.env.TEST_DATABASE_URL
  },
  async (t) => {
    const { databaseUrl, socketPath, beforeCleanup, logs } = await startApiServer(t, { env: { LOG_LEVEL: 'warn' } });
    const pool = new Pool({ connectionString: databaseUrl });
    beforeCleanup(() => pool.end());
    const account = await registerAccount(socketPath, 'operator');
    await pool.query("UPDATE users SET staff_role = 'admin' WHERE login = 'operator'");
    const cookie = await staffCookie(socketPath, account);
    const day = moscowDay(Date.now());
    const today = calendarDate(day);
    const yesterday = calendarDate(day - 1);
    const route = '/api/admin/metrics/room-creation';
    const report = async (range = `from=${yesterday}&to=${today}`) => {
      const result = await request(socketPath, { pathname: `${route}?${range}`, cookie }, RoomCreationReport);
      assert.equal(result.status, 200);
      assert.equal(result.headers['cache-control'], 'no-store');
      return result.body;
    };
    assert.equal((await request(socketPath, { pathname: route, cookie: account })).status, 401);
    const moderator = await registerAccount(socketPath, 'moderator');
    await pool.query("UPDATE users SET staff_role = 'moderator' WHERE login = 'moderator'");
    const moderatorCookie = await staffCookie(socketPath, moderator);
    assert.equal((await request(socketPath, { pathname: route, cookie: moderatorCookie })).status, 403);
    for (const range of [`from=${today}&to=${yesterday}`, `from=${calendarDate(day - 366)}`, 'from=2026-02-31']) {
      assert.equal((await request(socketPath, { pathname: `${route}?${range}`, cookie })).status, 400);
    }
    const empty = await report();
    assert.equal(empty.trackingSince, null);
    assert.equal(empty.counts, null);
    assert.deepEqual(empty.days, [
      { date: yesterday, total: null },
      { date: today, total: null }
    ]);

    const create = (body: object, creatorCookie?: string) =>
      request(socketPath, {
        method: 'POST',
        pathname: '/api/rooms',
        body,
        ...(creatorCookie && { cookie: creatorCookie })
      });
    assert.equal((await create({ button: 'lobby', isStatic: true })).status, 401);
    for (const button of ROOM_CREATION_BUTTONS) {
      const isStatic = button === 'lobby' || button === 'permanent_room_offer';
      const authenticated = isStatic || button === 'site_cta';
      assert.equal((await create({ button, isStatic }, authenticated ? account : undefined)).status, 201);
    }
    for (const payload of [{}, { button: 'future_button' }, { button: { unexpected: true } }]) {
      assert.equal((await create(payload)).status, 201);
    }
    let observed = await report();
    for (let attempt = 0; observed.counts?.total !== 9 && attempt < 50; attempt++) {
      await delay(20);
      observed = await report();
    }
    assert.equal(observed.trackingSince, today);
    assert.deepEqual(observed.days, [
      { date: yesterday, total: null },
      { date: today, total: 9 }
    ]);
    assert.deepEqual(observed.counts, { total: 9, account: 3, guest: 6, permanent: 2, temporary: 7 });
    assert.deepEqual(
      observed.buttons.map(({ button, total }) => [button, total]),
      [...ROOM_CREATION_BUTTONS.map((button) => [button, 1]), ['unknown', 3]]
    );
    assert.deepEqual(
      observed.buttons.find(({ button }) => button === 'site_cta'),
      {
        button: 'site_cta',
        total: 1,
        account: 1,
        guest: 0,
        permanent: 0,
        temporary: 1
      }
    );
    assert.deepEqual(
      observed.buttons.find(({ button }) => button === 'lobby'),
      {
        button: 'lobby',
        total: 1,
        account: 1,
        guest: 0,
        permanent: 1,
        temporary: 0
      }
    );
    const earlier = await report(`from=${yesterday}&to=${yesterday}`);
    assert.equal(earlier.trackingSince, today);
    assert.equal(earlier.counts, null);
    assert.deepEqual(earlier.buttons, []);

    await rollBackThrough(databaseUrl, '20261222120000_count_room_creation_buttons');
    assert.deepEqual(await report(), observed);
    await runMigrations({ databaseUrl, logger: { log() {}, info() {}, warn() {}, error() {} } });
    assert.deepEqual(await report(), observed);

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('LOCK TABLE metrics_room_creation_days IN ACCESS EXCLUSIVE MODE');
      const creation = await Promise.race([create({ button: 'guest_home' }), delay(2000, null, { ref: false })]);
      assert.equal(creation?.status, 201);
      await client.query('ALTER TABLE metrics_room_creation_days RENAME TO unavailable_room_creation_days');
      await client.query('COMMIT');
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
    for (let attempt = 0; !logs.stdout.includes('could not record room creation button') && attempt < 50; attempt++) {
      await delay(20);
    }
    assert.match(logs.stdout, /could not record room creation button/);
  }
);
