import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { createMetricsHistoryService } from '../../../src/domains/admin/metrics-history.service.ts';
import { createMetricsReportService } from '../../../src/domains/admin/metrics-report.service.ts';
import { runMigrations } from '../../../src/lib/migrate.ts';
import { kyselyOn } from '../../../src/platform/db/kysely.ts';
import { createTestDatabase } from '../../db-harness.ts';
import { rollBackThrough } from '../../migration-steps.ts';

const skip = !process.env.TEST_DATABASE_URL;
const silent = { log() {}, info() {}, warn() {}, error() {} };
const asOf = Date.parse('2027-02-20T12:00Z');

test('one guest and account linked at the report time occupy a single place in a live group', { skip }, async (t) => {
  const { pool, cleanup } = await createTestDatabase(t);
  t.after(cleanup);
  const db = kyselyOn(pool);
  const guest = randomUUID();
  const start = new Date('2027-02-18T12:00Z');
  await pool.query(
    "INSERT INTO users (id, login, password_hash, created_at) VALUES ('member','member','x','2026-10-12')"
  );
  await db
    .insertInto('voice_sessions')
    .values(
      [{ guest_id: guest }, { user_id: 'member' }].map((person) => ({
        ...person,
        room_id: 'main-room',
        room_kind: 'main',
        joined_at: start,
        left_at: new Date(+start + 900_000)
      }))
    )
    .execute();
  const service = createMetricsReportService({
    database: () => db,
    staff: { can: async () => true },
    now: () => asOf
  });
  const groups = async () => (await service.report('operator', { from: '2027-02-18', to: '2027-02-20' }))?.groups[0];
  assert.equal((await groups())?.rooms, 1);
  await db.insertInto('metrics_weak_links').values({ guest_id: guest, account_id: 'member', at: start }).execute();
  assert.equal((await groups())?.rooms, 0);
  await db.transaction().execute(async (trx) => {
    await trx
      .updateTable('metrics_weak_links')
      .set({ at: new Date('2026-10-12') })
      .where('guest_id', '=', guest)
      .execute();
  });
  assert.equal((await groups())?.rooms, 1);
  await db.insertInto('metrics_strong_links').values({ guest_id: guest, account_id: 'member', at: start }).execute();
  assert.equal((await groups())?.rooms, 0);
});

test(
  'one report uses live and frozen definitions, and distinguishes zero, provisional and unavailable',
  { skip },
  async (t) => {
    const { pool, cleanup, databaseUrl } = await createTestDatabase(t);
    t.after(cleanup);
    const db = kyselyOn(pool);
    const guest = randomUUID();
    const short = randomUUID();
    const peer = randomUUID();
    await pool.query(`
    INSERT INTO users (id, login, password_hash, created_at) VALUES ('member','member','x','2026-10-12');
    INSERT INTO user_activity_days (user_id, day) VALUES ('member','2026-10-19'), ('member','2027-02-19');
  `);
    const addStay = (room: string, id: string | null, at: string, seconds: number) =>
      pool.query(
        `INSERT INTO voice_sessions (room_id, guest_id, joined_at, left_at, room_kind) 
      VALUES ($1,$2,$3::timestamptz,$3::timestamptz + $4 * interval '1 second','main')`,
        [room, id, at, seconds]
      );
    await addStay('cross', guest, '2026-10-18T20:50Z', 20 * 60);
    await addStay('cross', peer, '2026-10-18T20:50Z', 20 * 60);
    await addStay('cross', guest, '2026-10-19T08:00Z', 5 * 60);
    await addStay('cross', guest, '2026-10-19T08:00Z', 5 * 60);
    await addStay('cross', peer, '2026-10-19T08:00Z', 5 * 60);
    await addStay('cross', null, '2026-10-19T08:00Z', 5 * 60);
    await db
      .insertInto('metrics_guest_messages')
      .values({ message_id: 'removed-room-message', guest_id: guest, at: new Date('2026-10-19T08:00Z') })
      .execute();
    await addStay('solo', short, '2027-02-16T08:00Z', 59);
    await addStay('solo', guest, '2027-02-16T08:00Z', 60);
    const report = createMetricsReportService({
      database: () => db,
      staff: { can: async (_actor, permission) => permission === 'stats.view' },
      now: () => asOf
    });
    const read = () => report.report('operator', { from: '2026-10-12', to: '2027-02-20' });
    const live = await read();
    assert.ok(live);
    assert.equal(live.groups[0]?.coverage.partial, true);
    assert.equal(live.groups[0]?.rooms, 0, 'the ten minutes on Sunday count towards Sunday only');
    const pastWeek = live.groups.find((row) => row.date === '2026-10-19');
    assert.ok(pastWeek);
    assert.equal(pastWeek.rooms, 1, 'exactly 15 minutes after clipping');
    assert.equal(pastWeek.people, 2, 'two tabs still represent one guest');
    assert.equal(pastWeek.overlapSeconds, 900);
    assert.equal(pastWeek.unknownPersonStays, 1);
    const activity = live.activity.find((row) => row.date === '2027-02-16');
    assert.equal(activity?.windows.dau.actions.voice.people, 1, '60 seconds qualifies and 59 seconds does not');
    assert.equal(live.connected.at(-1)?.wau, 1);
    assert.equal(live.groups.at(-1)?.coverage.provisional, true);
    const last = live.retention.at(-1);
    assert.ok(last);
    assert.equal(last.windows.w1.retained, null);
    const cohort = live.retention.find((row) => row.date === '2026-10-12');
    assert.ok(cohort);
    assert.equal(cohort.cohortSize, 2);
    assert.equal(cohort.windows.w1.retained, 2);
    assert.equal(cohort.windows.w1.rate, null);
    assert.equal(cohort.windows.w2.retained, 0);
    assert.equal(live.previousComparable?.date, '2027-02-08');

    await createMetricsHistoryService({ pool }).scrubVoice(new Date('2026-11-02T00:00Z'), new Date(asOf));
    const mixed = await read();
    assert.ok(mixed);
    assert.deepEqual(
      mixed.groups.find((row) => row.date === pastWeek.date),
      { ...pastWeek, frozen: true }
    );
    assert.deepEqual(mixed.activity.at(-1), live.activity.at(-1));
    assert.equal(mixed.groups.at(-1)?.frozen, false);
    const historicActivity = mixed.activity.find((row) => row.date === '2026-10-19');
    assert.equal(historicActivity?.frozen, true);
    assert.equal(historicActivity.windows.dau.actions.message.people, 1);
    assert.equal(await db.selectFrom('metrics_guest_messages').select('message_id').executeTakeFirst(), undefined);

    await rollBackThrough(databaseUrl, '20261208140000_add_metrics_reporting');
    assert.deepEqual((await read())?.groups, mixed.groups);
    assert.equal((await runMigrations({ databaseUrl, logger: silent })).length, 2);
    await assert.rejects(report.report('operator', { from: '2026-02-30', to: '2027-02-20' }), { statusCode: 400 });
    await assert.rejects(report.report('operator', { from: '2025-01-01', to: '2027-02-20' }), { statusCode: 400 });
  }
);

test(
  'funnel requires ordered admission and five continuous minutes, with first-room credit and source maturity',
  { skip },
  async (t) => {
    const { pool, cleanup } = await createTestDatabase(t);
    t.after(cleanup);
    const db = kyselyOn(pool);
    const guest = randomUUID();
    const almost = randomUUID();
    const peer = randomUUID();
    const nextPeer = randomUUID();
    await pool.query(`
    INSERT INTO users (id, login, password_hash, created_at) VALUES
      ('creator','creator','x','2026-12-01'),('converted','converted','x','2026-12-08T10:00Z'),
      ('inactive','inactive','x','2026-12-08T10:00Z'),('second-creator','second-creator','x','2026-12-01');
    INSERT INTO metrics_registration_sources (account_id, source, at)
      VALUES ('converted','invite','2026-12-08T10:00Z'),('inactive','direct','2026-12-08T10:00Z');
    INSERT INTO metrics_room_creators (namespace, person_id, at, room_id)
      VALUES ('account','creator','2026-12-07T08:00Z','first'),('account','second-creator','2026-12-07T08:00Z','second');
  `);
    await pool.query(
      `INSERT INTO metrics_strong_links (guest_id, account_id, at) VALUES ($1,'converted','2026-12-08T10:00Z')`,
      [guest]
    );
    const open = async (id: string, room: string, at: string) => {
      await pool.query(
        `INSERT INTO metrics_link_opens (namespace, person_id, room_id, at)
      VALUES ('guest',$1,$2,$3)`,
        [id, room, at]
      );
      await pool.query(
        `INSERT INTO metrics_voice_attempts (namespace, person_id, room_id, at)
      VALUES ('guest',$1,$2,$3::timestamptz + interval '1 second')`,
        [id, room, at]
      );
    };
    await open(guest, 'first', '2026-12-07T09:00Z');
    await open(guest, 'second', '2026-12-07T10:00Z');
    await open(almost, 'first', '2026-12-07T09:00Z');
    const voice = (id: string, at: string, seconds: number) =>
      pool.query(
        `INSERT INTO voice_sessions (room_id, guest_id, joined_at, metrics_admitted_at, metrics_admission_tracked, left_at)
      VALUES ('first',$1,$2,$2,true,$2::timestamptz + $3 * interval '1 second')`,
        [id, at, seconds]
      );
    await voice(guest, '2026-12-07T09:01Z', 300);
    await voice(almost, '2026-12-07T09:01Z', 299);
    await voice(peer, '2026-12-07T09:01Z', 150);
    await voice(nextPeer, '2026-12-07T09:03:30Z', 150);
    let now = Date.parse('2026-12-10T10:00Z');
    const report = createMetricsReportService({ database: () => db, staff: { can: async () => true }, now: () => now });
    const read = async () => (await report.report('operator', { from: '2026-12-07', to: '2026-12-08' }))?.conversion[0];
    const live = await read();
    assert.ok(live);
    assert.equal(live.coverage.provisional, true);
    assert.equal(live.matureAt, '2027-01-12T21:00:00.000Z');
    assert.deepEqual(live.funnel, { entries: 2, attempts: 2, admissions: 2, activations: 1 });
    assert.deepEqual(live.registration, { afterActivation: 1, withoutActivation: 1 });
    assert.equal(live.sources.invite, 1);
    assert.equal(live.sources.direct, 1);
    assert.deepEqual(live.virality.creators, [
      { roomsCreated: 1, guestArrivals: 2, guestJoins: 2, linkedRegistrations: 1 },
      { roomsCreated: 1, guestArrivals: 1, guestJoins: 0, linkedRegistrations: 0 }
    ]);

    now = Date.parse('2027-04-04T10:00Z');
    await createMetricsHistoryService({ pool }).scrubVoice(new Date('2027-01-03T00:00Z'), new Date(now));
    const frozen = await read();
    assert.equal(frozen?.frozen, true);
    assert.equal(frozen?.coverage.provisional, false);
    assert.deepEqual(frozen?.virality, live.virality);
    assert.deepEqual(frozen?.registration, live.registration);
    assert.equal(await db.selectFrom('metrics_link_opens').select('person_id').executeTakeFirst(), undefined);
    const link = await db.selectFrom('metrics_strong_links').selectAll().executeTakeFirstOrThrow();
    assert.equal(link.funnel_credit_frozen, true);
    assert.equal(link.room_credit_frozen, true);
  }
);
