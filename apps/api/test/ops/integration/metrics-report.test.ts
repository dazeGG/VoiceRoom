import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import test from 'node:test';
import { Kysely, PostgresDialect } from 'kysely';
import { createRoomStore } from '../../../src/app/room-store.ts';
import { DAY_MS } from '../../../src/domains/admin/metrics-calendar.policy.ts';
import {
  observeGuestAction,
  recordConversionIntake,
  recordRoomCreator,
  recordVoiceAttempt
} from '../../../src/domains/admin/metrics-conversion.repository.ts';
import { eraseGuestMetrics } from '../../../src/domains/admin/metrics-history.repository.ts';
import { createMetricsHistoryService } from '../../../src/domains/admin/metrics-history.service.ts';
import { createMetricsReportService } from '../../../src/domains/admin/metrics-report.service.ts';
import { readPerson } from '../../../src/domains/admin/people.repository.ts';
import { runMigrations } from '../../../src/lib/migrate.ts';
import { kyselyOn } from '../../../src/platform/db/kysely.ts';
import type { DB } from '../../../src/platform/db/schema.ts';
import { createTestDatabase } from '../../db-harness.ts';
import { rollBackThrough } from '../../migration-steps.ts';

const skip = !process.env.TEST_DATABASE_URL;
const silent = { log() {}, info() {}, warn() {}, error() {} };
const asOf = Date.parse('2027-02-20T12:00Z');

test(
  'a first-sighting cohort includes ten passive and two active guests live and after detail scrub',
  { skip },
  async (t) => {
    const { pool, cleanup } = await createTestDatabase(t);
    t.after(cleanup);
    const db = kyselyOn(pool);
    const firstSeen = new Date('2026-11-03T08:00Z');
    const week = '2026-11-02';
    const guests = Array.from({ length: 12 }, () => randomUUID());
    for (const guest of guests) {
      await recordConversionIntake(
        db,
        { namespace: 'guest', person_id: guest },
        { kind: 'sighting' },
        '',
        firstSeen,
        'fixture'
      );
    }
    for (const guest of guests.slice(-2)) await observeGuestAction(db, guest, new Date(+firstSeen + 1));
    const report = createMetricsReportService({
      database: () => db,
      staff: { can: async () => true },
      now: () => asOf
    });
    const retention = async () => (await report.report('operator', { from: week, to: week }))?.retention[0];
    assert.equal((await retention())?.cohortSize, 12);
    assert.equal((await retention())?.frozen, false);
    await createMetricsHistoryService({ pool }).scrubVoice(new Date(asOf - 90 * DAY_MS), new Date(asOf));
    assert.deepEqual(await db.selectFrom('metrics_guest_sightings').selectAll().execute(), []);
    const milestones = await db
      .selectFrom('metrics_person_milestones')
      .select('person_id')
      .where('namespace', '=', 'guest')
      .execute();
    assert.deepEqual(milestones.map(({ person_id }) => person_id).sort(), guests.slice(-2).sort());
    assert.equal((await retention())?.cohortSize, 12);
    assert.equal((await retention())?.frozen, true);
  }
);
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
    for (const id of [guest, peer]) await observeGuestAction(db, id, new Date('2026-10-18T20:50Z'));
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

    const rolledBack = await rollBackThrough(databaseUrl, '20261208140000_add_metrics_reporting');
    assert.deepEqual((await read())?.groups, mixed.groups);
    assert.equal((await runMigrations({ databaseUrl, logger: silent })).length, rolledBack);
    await assert.rejects(report.report('operator', { from: '2026-02-30', to: '2027-02-20' }), { statusCode: 400 });
    await assert.rejects(report.report('operator', { from: '2025-01-01', to: '2027-02-20' }), { statusCode: 400 });
  }
);

test('a fully frozen week reads only stored totals and anonymous coverage', { skip }, async (t) => {
  const { pool, cleanup } = await createTestDatabase(t);
  t.after(cleanup);
  const opening = new Date('2026-12-07T10:00Z');
  await recordConversionIntake(kyselyOn(pool), null, { kind: 'sighting' }, '', opening, 'synthetic');
  const now = new Date('2027-04-04T10:00Z');
  const history = createMetricsHistoryService({ pool });
  await history.scrubVoice(new Date('2027-01-03T00:00Z'), now);
  await history.scrubActivity('2027-01-03', now);
  const statements: string[] = [];
  const db = new Kysely<DB>({
    dialect: new PostgresDialect({ pool }),
    log: (event) => {
      if (event.level === 'query') statements.push(event.query.sql);
    }
  });
  const report = createMetricsReportService({ database: () => db, staff: { can: async () => true }, now: () => +now });
  const result = await report.report('operator', { from: '2026-12-07', to: '2026-12-13' });
  assert.ok(result);
  for (const series of [
    result.groups,
    result.activity,
    result.connected,
    result.retention,
    result.conversion,
    result.quality
  ]) {
    assert.ok(series?.length && series.every((row) => row.frozen));
  }
  const inputs = [
    'users',
    'user_activity_days',
    'voice_sessions',
    'voice_session_samples',
    'direct_messages',
    'room_messages',
    'metrics_guest_messages',
    'room_message_reactions',
    'direct_message_reactions',
    'rooms',
    'room_memberships',
    'metrics_person_milestones',
    'metrics_strong_links',
    'metrics_weak_links',
    'metrics_room_creators',
    'metrics_link_opens',
    'metrics_voice_attempts',
    'metrics_registration_sources'
  ];
  assert.deepEqual(
    statements.filter((query) => inputs.some((table) => query.includes(`"${table}"`))),
    []
  );
  statements.length = 0;
  const beforeCapture = await report.report('operator', { from: '2026-11-02', to: '2026-11-08' });
  assert.equal(beforeCapture?.groups[0]?.frozen, true);
  assert.equal(beforeCapture?.conversion[0]?.coverage.observedFrom, null);
  assert.ok(statements.every((query) => inputs.every((table) => !query.includes(`"${table}"`))));

  statements.length = 0;
  await report.report('operator', { from: '2027-04-04', to: '2027-04-04' });
  const sampleRead = statements.find((query) => query.includes('"voice_session_samples"'));
  assert.ok(sampleRead);
  assert.match(sampleRead, /"at" >= \$\d+/);
  assert.match(sampleRead, /"at" < \$\d+/);
  assert.match(sampleRead, /"left_at" <= \$\d+/);
  const voiceReads = statements.filter((query) => query.includes('"voice_sessions"') && query !== sampleRead);
  assert.equal(voiceReads.length, 3, 'history, conversion and quality each read bounded stays');
  for (const query of voiceReads) {
    assert.match(query, /"joined_at" < \$\d+/);
    assert.match(query, /"left_at" >=? \$\d+/);
    assert.match(query, /"left_at" <= \$\d+/);
  }
});

test(
  'one live week uses bounded inputs and persisted cohort first sightings with a missing or dirty guard',
  { skip },
  async (t) => {
    const { pool, cleanup } = await createTestDatabase(t);
    t.after(cleanup);
    const statements: { sql: string; parameters: readonly unknown[] }[] = [];
    const db = new Kysely<DB>({
      dialect: new PostgresDialect({ pool }),
      log: (event) => {
        if (event.level === 'query') statements.push(event.query);
      }
    });
    const old = randomUUID();
    const member = randomUUID();
    const withoutMilestone = randomUUID();
    const beginning = new Date('2027-02-16T08:00Z');
    const returning = new Date('2027-02-22T08:00Z');
    const now = new Date('2027-03-20T12:00Z');
    await observeGuestAction(db, old, new Date('2026-11-02T08:00Z'));
    await observeGuestAction(db, member, beginning);
    await db
      .insertInto('users')
      .values({ id: 'existing', login: 'existing', password_hash: 'unused', created_at: new Date('2026-10-12') })
      .execute();
    await db.insertInto('user_activity_days').values({ user_id: 'existing', day: beginning }).execute();
    for (const table of ['metrics_strong_links', 'metrics_weak_links'] as const) {
      await db.insertInto(table).values({ guest_id: old, account_id: 'existing', at: beginning }).execute();
    }
    await db
      .insertInto('metrics_guest_messages')
      .values([
        { guest_id: old, message_id: 'old', at: beginning },
        { guest_id: withoutMilestone, message_id: 'unattributed-first-sighting', at: beginning },
        { guest_id: member, message_id: 'returning', at: returning }
      ])
      .execute();

    const report = createMetricsReportService({
      database: () => db,
      staff: { can: async () => true },
      now: () => +now
    });
    const sources = [
      'user_activity_days',
      'voice_sessions',
      'direct_messages',
      'room_messages',
      'metrics_guest_messages',
      'room_message_reactions',
      'direct_message_reactions',
      'rooms',
      'metrics_person_milestones',
      'metrics_room_creators',
      'users',
      'metrics_strong_links',
      'metrics_weak_links',
      'metrics_link_opens',
      'metrics_voice_attempts',
      'metrics_registration_sources',
      'metrics_conversion_coverage'
    ];
    for (const guard of ['missing', 'dirty']) {
      if (guard === 'dirty') {
        await db
          .insertInto('metrics_history_guard')
          .values({
            as_of: now,
            voice_before: beginning,
            activity_before: beginning,
            voice_dirty: true,
            activity_dirty: true
          })
          .execute();
      }
      statements.length = 0;
      const result = await report.report('operator', { from: '2027-02-15', to: '2027-02-21' });
      assert.equal(result?.retention[0]?.frozen, false, guard);
      assert.equal(result?.retention[0]?.cohortSize, 1, guard);
      assert.equal(result?.retention[0]?.windows.w1.retained, 1, guard);
      assert.equal(result?.activity[1]?.windows.dau.actions.message.people, 2, guard);

      for (const source of sources) {
        const queries = statements.filter(({ sql }) => sql.includes(`from "${source}"`));
        assert.ok(queries.length, `${guard}: ${source} was read`);
        for (const query of queries) {
          assert.match(query.sql, />=? \$\d+/, `${guard}: ${source} lower date bound`);
          assert.match(query.sql, /<=? \$\d+/, `${guard}: ${source} upper date bound`);
        }
      }
      const bounds = (table: string) => statements.find(({ sql }) => sql.includes(`from "${table}"`))?.parameters;
      assert.deepEqual(bounds('metrics_person_milestones'), [
        now,
        new Date('2027-02-14T21:00Z'),
        new Date('2027-02-21T21:00Z')
      ]);
      assert.ok(
        bounds('metrics_guest_messages')?.some(
          (value) => value instanceof Date && +value === Date.parse('2027-01-16T21:00Z')
        )
      );
      assert.ok(bounds('user_activity_days')?.includes('2027-01-17'));
    }
  }
);

test('People detail restricts live input reads to the selected guest', { skip }, async (t) => {
  const { pool, cleanup } = await createTestDatabase(t);
  t.after(cleanup);
  const guestId = randomUUID();
  const otherGuestId = randomUUID();
  const cutoff = new Date('2027-01-01T00:00Z');
  const asOf = new Date('2027-02-01T00:00Z');
  const secret = 'fixture-opaque-key';
  const ref = `person-${createHash('sha256').update(`guest:${guestId}:${secret}`).digest('hex')}`;
  const statements: { sql: string; parameters: readonly unknown[] }[] = [];
  const db = new Kysely<DB>({
    dialect: new PostgresDialect({ pool }),
    log: (event) => {
      if (event.level === 'query') statements.push(event.query);
    }
  });
  for (const id of [guestId, otherGuestId]) {
    await db
      .insertInto('metrics_guest_messages')
      .values({
        message_id: `fixture-${id}`,
        guest_id: id,
        at: new Date(+asOf - DAY_MS)
      })
      .execute();
  }
  statements.length = 0;
  const detail = await readPerson(db, ref, { asOf, cutoff, secret });
  assert.equal(detail?.actions.message, 1);
  const detailReads = statements.filter(
    (query) =>
      query.sql.startsWith('select') &&
      (query.sql.includes('"voice_sessions"') || query.sql.includes('"metrics_guest_messages"'))
  );
  assert.equal(detailReads.length, 2);
  assert.ok(detailReads.every((query) => query.parameters.includes(guestId)));
});

test('entry windows written or backfilled for days 0, 29 and 36 survive a scrub of day 0', { skip }, async (t) => {
  const { pool, cleanup, databaseUrl } = await createTestDatabase(t);
  t.after(cleanup);
  const db = kyselyOn(pool);
  const migration = '20261208160000_harden_metrics_reporting';
  const start = Date.parse('2026-12-07T10:00Z');
  const at = (day: number) => new Date(start + day * DAY_MS);
  const roomId = 'window-room';
  const legacyGuest = randomUUID();
  const guest = randomUUID();
  await db
    .insertInto('users')
    .values(['legacy', 'member'].map((id) => ({ id, login: id, password_hash: 'unused', created_at: at(28) })))
    .execute();
  await db
    .insertInto('metrics_strong_links')
    .values([
      { guest_id: legacyGuest, account_id: 'legacy', at: at(28) },
      { guest_id: guest, account_id: 'member', at: at(28) }
    ])
    .execute();
  const rolledBack = await rollBackThrough(databaseUrl, migration);
  // The old writer stored opens for the linked account and guest independently.
  await db
    .insertInto('metrics_link_opens')
    .values([
      { namespace: 'guest', person_id: legacyGuest, room_id: roomId, at: at(0) },
      { namespace: 'account', person_id: 'legacy', room_id: roomId, at: at(29) },
      { namespace: 'guest', person_id: legacyGuest, room_id: roomId, at: at(36) }
    ])
    .execute();
  assert.equal((await runMigrations({ databaseUrl, logger: silent })).length, rolledBack);
  const open = (namespace: 'guest' | 'account', person_id: string, day: number) =>
    recordConversionIntake(db, { namespace, person_id }, { kind: 'link_open', roomId }, roomId, at(day), 'synthetic');
  await open('guest', guest, 0);
  await open('account', 'member', 29);
  await open('account', 'member', 36);
  assert.deepEqual(
    await db
      .selectFrom('metrics_link_opens')
      .select(['at', 'starts_window'])
      .where('person_id', 'in', [guest, 'member'])
      .orderBy('at')
      .execute(),
    [
      { at: at(0), starts_window: true },
      { at: at(36), starts_window: true }
    ]
  );
  const report = createMetricsReportService({
    database: () => db,
    staff: { can: async () => true },
    now: () => +at(92)
  });
  const read = async () => (await report.report('operator', { from: '2027-01-04', to: '2027-01-17' }))?.conversion;
  const before = await read();
  assert.ok(before && before.every((row) => !row.frozen));
  assert.deepEqual(
    before.map((row) => row.funnel.entries),
    [0, 2]
  );
  await createMetricsHistoryService({ pool }).scrubVoice(at(2), at(92));
  assert.equal(
    await db.selectFrom('metrics_link_opens').select('at').where('at', '=', at(0)).executeTakeFirst(),
    undefined
  );
  const after = await read();
  assert.ok(after && after.every((row) => !row.frozen));
  assert.deepEqual(
    after.map((row) => row.funnel.entries),
    [0, 2]
  );
});

test('guest message detail requires a guarded scrub or erasure and survives product deletions', { skip }, async (t) => {
  const { pool, cleanup } = await createTestDatabase(t);
  t.after(cleanup);
  const db = kyselyOn(pool);
  const rooms = createRoomStore({ pool });
  const now = Date.parse('2027-02-20T12:00Z');
  const at = new Date(now - 31 * DAY_MS);
  const guestId = randomUUID();
  const erasedGuest = randomUUID();
  const guest = { namespace: 'guest', person_id: guestId } as const;
  await db
    .insertInto('users')
    .values({ id: 'to-delete', login: 'to-delete', password_hash: 'unused', created_at: at })
    .execute();
  await rooms.createRoom({ roomId: 'temporary', isStatic: false, now: +at });
  await rooms.createRoom({ roomId: 'deleted', isStatic: true, now: +at });
  await rooms.createRoom({ roomId: 'retained', isStatic: true, now: +at });
  for (const roomId of ['temporary', 'deleted', 'retained']) {
    await rooms.appendMessage(roomId, { id: roomId, text: 'synthetic', createdAt: +at }, +at);
    await db.insertInto('metrics_guest_messages').values({ message_id: roomId, guest_id: guestId, at }).execute();
    await recordRoomCreator(db, roomId, guest, at);
    await recordConversionIntake(db, guest, { kind: 'link_open', roomId }, roomId, at, 'synthetic');
    await recordVoiceAttempt(db, guest, roomId, at);
    await db
      .insertInto('voice_sessions')
      .values({
        room_id: roomId,
        guest_id: guestId,
        joined_at: at,
        left_at: new Date(+at + 60_000)
      })
      .execute();
  }
  await db.insertInto('metrics_guest_messages').values({ message_id: 'erased', guest_id: erasedGuest, at }).execute();
  await db
    .insertInto('metrics_registration_sources')
    .values({ account_id: 'to-delete', source: 'unknown', at })
    .execute();
  for (const table of ['metrics_strong_links', 'metrics_weak_links'] as const) {
    await db.insertInto(table).values({ account_id: 'to-delete', guest_id: randomUUID(), at }).execute();
  }
  await assert.rejects(
    db.deleteFrom('metrics_guest_messages').execute(),
    /Guest message history has not been materialized/
  );
  assert.equal(await rooms.softDeleteMessage('retained', 'retained'), true);
  await db.updateTable('room_messages').set({ deleted_at: at }).where('id', '=', 'retained').execute();
  assert.ok(await rooms.deleteRoom('deleted', +at + 1));
  assert.equal(await rooms.pruneRooms(+at + DAY_MS), true);
  await rooms.purgeDeleted({ now, olderThanMs: DAY_MS });
  assert.equal(
    (await db.selectFrom('rooms').select('id').where('id', 'in', ['temporary', 'deleted']).execute()).length,
    0
  );
  assert.equal(
    (
      await db
        .selectFrom('room_messages')
        .select('id')
        .where('id', 'in', ['temporary', 'deleted', 'retained'])
        .execute()
    ).length,
    0
  );
  assert.ok(await rooms.getRoom('retained'));
  assert.equal((await db.selectFrom('metrics_guest_messages').selectAll().execute()).length, 4);
  assert.equal((await db.selectFrom('metrics_room_creators').selectAll().execute()).length, 3);
  assert.equal((await db.selectFrom('metrics_link_opens').selectAll().execute()).length, 3);
  assert.equal((await db.selectFrom('metrics_voice_attempts').selectAll().execute()).length, 3);
  assert.equal(
    (await db.selectFrom('voice_sessions').select('room_id').where('room_id', 'is not', null).execute()).length,
    3
  );
  await db.deleteFrom('users').where('id', '=', 'to-delete').execute();
  assert.equal((await db.selectFrom('metrics_registration_sources').selectAll().execute()).length, 0);
  assert.equal((await db.selectFrom('metrics_strong_links').selectAll().execute()).length, 0);
  assert.equal((await db.selectFrom('metrics_weak_links').selectAll().execute()).length, 0);
  await eraseGuestMetrics(db, erasedGuest);
  assert.equal((await db.selectFrom('metrics_guest_messages').selectAll().execute()).length, 3);
  const before = new Date(+at + DAY_MS);
  await createMetricsHistoryService({ pool }).scrubVoice(before, new Date(+before + 90 * DAY_MS));
  assert.equal((await db.selectFrom('metrics_guest_messages').selectAll().execute()).length, 0);
});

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
