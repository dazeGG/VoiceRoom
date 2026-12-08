import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import test, { type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { Selectable } from 'kysely';
import type { Pool } from 'pg';
import { createActivityRepository } from '../../../src/domains/account/activity.repository.ts';
import { eraseGuestMetrics, materializeHistory } from '../../../src/domains/admin/metrics-history.repository.ts';
import { createMetricsHistoryService } from '../../../src/domains/admin/metrics-history.service.ts';
import {
  createVoiceSessionRepository,
  type FinishedVoiceSession
} from '../../../src/domains/rooms/voice-session.repository.ts';
import { runMigrations } from '../../../src/lib/migrate.ts';
import { kyselyOn } from '../../../src/platform/db/kysely.ts';
import { lockKeys, lockXact } from '../../../src/platform/db/locks.ts';
import type { Json, MetricsPersonMilestones } from '../../../src/platform/db/schema.ts';
import { createTestDatabase } from '../../db-harness.ts';
import { seedVoiceCall } from '../../fixtures/voice-call.ts';
import { rollBackThrough } from '../../migration-steps.ts';

const skip = !process.env.TEST_DATABASE_URL;
const AS_OF = new Date('2027-02-20T12:00:00Z');
const SILENT = { log() {}, info() {}, warn() {}, error() {} };
const SAME_ID = '00000000-0000-4000-8000-0000000000ab';
const VISITOR_ID = '00000000-0000-4000-8000-000000000002';
const guests = new Map([['same', SAME_ID]]);

function guestId(label: string): string {
  const id = guests.get(label) ?? randomUUID();
  guests.set(label, id);
  return id;
}

async function setup(t: TestContext) {
  const instance = await createTestDatabase(t);
  t.after(instance.cleanup);
  return instance;
}

function stay(room: string, guest: string | null, start: string | number, seconds: number): FinishedVoiceSession {
  const at = typeof start === 'number' ? start : Date.parse(start);
  return {
    roomId: room,
    userId: null,
    guestId: guest === null ? null : guestId(guest),
    guestName: null,
    client: 'browser',
    os: '',
    browser: '',
    ip: '',
    joinedAt: at,
    leftAt: at + seconds * 1000
  };
}

// The previous release scrubbed these columns by the same strict cutoffs.
const roomSql = `UPDATE voice_sessions SET room_id=NULL, guest_name=NULL, guest_id=NULL, client_id=NULL, ip_key=NULL,
    location=NULL, network=NULL, join_timing=NULL WHERE room_id IS NOT NULL AND joined_at < $1`;
const accountSql = `UPDATE voice_sessions SET user_id=NULL, client=NULL, os=NULL, browser=NULL, desktop_version=NULL
    WHERE joined_at < $1::date::timestamp AT TIME ZONE 'Europe/Moscow' AND
    (user_id IS NOT NULL OR client IS NOT NULL OR os IS NOT NULL OR browser IS NOT NULL OR desktop_version IS NOT NULL)`;
const daySql = 'DELETE FROM user_activity_days WHERE day < $1::date';

async function seedIdentifiableDetail(pool: Pool) {
  await pool.query(`INSERT INTO users (id, login, password_hash, created_at)
    VALUES ('member','member','x','2026-10-12')`);
  await pool.query(`INSERT INTO user_activity_days (user_id, day)
    VALUES ('member','2026-10-19'), ('member','2026-11-02')`);
  await pool.query(
    `INSERT INTO voice_sessions (room_id, user_id, guest_id, client, joined_at, left_at) VALUES
    ('room','member',NULL,'browser','2026-10-19T21:00:00Z','2026-10-19T21:15:00Z'),
    ('room',NULL,$1,'browser','2026-10-19T21:00:00Z','2026-10-19T21:15:00Z'),
    ('room','member',NULL,'browser','2026-11-01T21:00:00Z','2026-11-01T21:15:00Z')`,
    [VISITOR_ID]
  );
}

test('historical cutoffs preserve overlap, action windows, cohorts and monotonic milestones', { skip }, async (t) => {
  const { pool } = await setup(t);
  await pool.query(
    `INSERT INTO users (id, login, password_hash, created_at) VALUES
    ($1,'account-same','x','2026-10-01'),('new','new','x','2026-10-26T08:00:00Z')`,
    [SAME_ID]
  );
  await pool.query(
    'UPDATE widget_boundary_activation SET widget_boundary_required = true, widget_admission_enabled = true'
  );
  await pool.query(`INSERT INTO rooms (id, kind, is_static, owner_id, created_at) VALUES
    ('cross','main',true,NULL,'2026-10-15'),('limit','widget',false,NULL,'2026-10-15'),
    ('temp','main',false,NULL,'2026-10-15'),('phone','call',false,NULL,'2026-10-15'),
    ('meet','meet',false,NULL,'2026-10-15'),('created','main',true,'new','2026-10-26T08:30:00Z')`);
  await pool.query(`INSERT INTO room_memberships (id, room_id, user_id, role, created_at)
    VALUES ('created-membership','created','new','owner','2026-10-26T08:30:00Z')`);

  const sessions = createVoiceSessionRepository({ pool });
  const at = Date.parse('2026-10-20T09:00:00Z');
  const crossing = Date.parse('2026-10-18T20:50:00Z');
  const short = [stay('short', 'short-a', at, 1200), stay('short', 'short-a', at + 1000, 1100)];
  const limit = [stay('limit', 'limit-a', at, 1200), stay('limit', 'limit-a', at + 1000, 1100)];
  for (const [index, offset] of [0, 400_000, 800_000].entries()) {
    short.push(stay('short', 'short-b', at + offset, index === 2 ? 299 : 300));
    limit.push(stay('limit', 'limit-b', at + offset, index === 0 ? 150 : 300));
  }
  limit.push(stay('limit', 'limit-c', at + 150_000, 150));

  await sessions.recordSessions([
    ...short,
    ...limit,
    ...['cross-a', 'cross-b'].flatMap((guest) => [
      stay('cross', guest, crossing, 1200),
      stay('cross', guest, crossing - 86_400_000, 300),
      stay('cross', guest, at, 300)
    ]),
    ...['phone', 'meet'].flatMap((room) => [stay(room, 'system-a', at, 1200), stay(room, 'system-b', at, 1200)]),
    stay('limit', null, at, 300),
    stay('limit', null, at, 0),
    stay('temp', 'same', at, 900),
    { ...stay('temp', null, at, 900), userId: SAME_ID },
    stay('unclassified', 'same', at, 900),
    stay('unclassified', 'unknown-other', at, 900),
    stay('solo', 'five-minutes', at, 300),
    stay('threshold', 'exact', '2026-10-25T20:59:00Z', 60),
    stay('threshold', 'shorter', '2026-10-26T09:00:00Z', 59),
    stay('continuing', 'overnight', '2026-10-26T20:58:00Z', 121),
    stay('threshold', 'exact', '2026-11-02T09:00:00Z', 60),
    stay('threshold', 'exact', '2026-11-09T09:00:00Z', 60),
    stay('threshold', 'exact', '2026-11-16T09:00:00Z', 60)
  ]);
  await pool.query("UPDATE voice_sessions SET metrics_room_kind = NULL WHERE room_id IN ('cross', 'phone', 'meet')");
  await pool.query("DELETE FROM rooms WHERE id = 'temp'");
  await pool.query(
    `INSERT INTO user_activity_days (user_id, day) VALUES
    ($1,'2026-10-19'),($1,'2026-10-22'),('new','2026-10-26')`,
    [SAME_ID]
  );
  await pool.query(`INSERT INTO room_messages (id, room_id, author_user_id, text, created_at) VALUES
    ('account-message','created','new','test','2026-10-26T09:00:00Z'),
    ('anonymous-message','created',NULL,'test','2026-10-26T09:00:00Z')`);
  await pool.query(
    `INSERT INTO room_message_reactions (message_id, emoji, user_id, revision, created_at)
    VALUES ('account-message','👍',$1,1,'2026-10-26T10:00:00Z')`,
    [SAME_ID]
  );
  await pool.query(
    `INSERT INTO direct_messages (id, sender_id, recipient_id, body, metadata, created_at) VALUES
    ('call-message','new',$1,'Voice call',jsonb_build_object('kind','voice-call','call',jsonb_build_object(
      'firstConnectedAt',extract(epoch FROM '2026-10-26T12:01:00Z'::timestamptz)*1000)),'2026-10-26T12:00:00Z'),
    ('room-invite',$1,'new','Room invite','{"kind":"room-invite"}','2026-10-26T13:00:00Z')`,
    [SAME_ID]
  );

  const service = createMetricsHistoryService({ pool, now: () => AS_OF.getTime() });
  const cutoff = new Date('2026-11-03T00:00:00Z');
  const before = await service.dryRun(cutoff);
  assert.deepEqual(before.scrub, { canProceed: true, reason: null });
  const first = before.groups.find((row) => row.week === '2026-10-12');
  assert.equal(first?.coverage.partial, true);
  assert.equal(first?.room_count, 1);
  assert.equal(first?.overlap_seconds, 900);
  const second = before.groups.find((row) => row.week === '2026-10-19');
  assert.equal(second?.overlap_seconds, 3600);
  assert.equal(second?.room_count, 4);
  assert.equal(second?.people_count, 8);
  assert.deepEqual(second?.room_kinds.widget, { rooms: 1, people: 3, overlapSeconds: 900 });
  assert.deepEqual(second?.room_kinds.temporary_main, { rooms: 1, people: 2, overlapSeconds: 900 });
  assert.deepEqual(second?.room_kinds.unknown, { rooms: 1, people: 2, overlapSeconds: 900 });
  assert.equal(second?.unknown_person_stays, 2);
  assert.equal(second?.unknown_person_seconds, 300);

  const meaningful = before.days.find((row) => row.day === '2026-10-26');
  assert.equal(meaningful?.dau, 4);
  assert.equal(meaningful?.wau, 16);
  assert.equal(meaningful?.mau, 16);
  assert.equal(meaningful?.account_dau, 2);
  assert.equal(meaningful?.account_wau, 2);
  assert.equal(meaningful?.account_mau, 2);
  assert.equal(meaningful?.coverage.mau.partial, true);
  assert.equal(meaningful?.coverage.partial, true);
  assert.equal(meaningful?.coverage.wau.partial, true);
  assert.deepEqual(meaningful?.coverage.wau.sources, {
    voice: 'full',
    messages: 'surviving_records',
    reactions: 'surviving_records',
    calls: 'approximate',
    room_creations: 'surviving_records'
  });
  assert.equal(meaningful?.coverage.mau.sources.voice, 'partial');
  assert.deepEqual(meaningful?.actions.dau, {
    voice: { people: 2, accounts: 0 },
    message: { people: 1, accounts: 1 },
    reaction: { people: 1, accounts: 1 },
    call_placed: { people: 1, accounts: 1 },
    call_answered: { people: 1, accounts: 1 },
    room_created: { people: 1, accounts: 1 }
  });
  assert.equal(before.days.find((row) => row.day === '2026-10-27')?.dau, 1);
  assert.equal(before.days.at(-1)?.day, '2026-12-02');
  assert.equal(before.weeklyTotals.at(-1)?.week, '2027-02-15');
  assert.equal(before.connectedDays.find((row) => row.day === '2026-10-26')?.wau, 2);
  assert.equal(before.connectedDays.find((row) => row.day === '2026-10-26')?.mau, 2);
  const cohort = before.cohorts.find((row) => row.week === '2026-10-19');
  assert.ok(cohort && cohort.cohort_size > 0);
  // The exact minute ended Monday, but the first voice connection was Sunday.
  assert.deepEqual([cohort.w1, cohort.w2, cohort.w4], [1, 1, 1]);
  assert.equal((await pool.query('SELECT * FROM metrics_history_guard')).rowCount, 0, 'preview has no writes');

  await service.scrubVoice(cutoff, AS_OF);
  await service.scrubActivity('2026-11-03', AS_OF);
  const readGroups = () =>
    pool.query<{ week: Date; room_count: number; people_count: number; overlap_seconds: number }>(
      'SELECT week, room_count, people_count, overlap_seconds FROM metrics_live_group_weeks ORDER BY week'
    );
  const readMilestones = () =>
    pool.query<Selectable<MetricsPersonMilestones>>(
      'SELECT * FROM metrics_person_milestones ORDER BY namespace, person_id'
    );
  const stored = await readGroups();
  const milestones = await readMilestones();
  assert.equal(
    milestones.rows.find((row) => row.namespace === 'account' && row.person_id === SAME_ID)?.coverage_partial,
    true
  );
  assert.equal(
    milestones.rows.find((row) => row.namespace === 'account' && row.person_id === 'new')?.coverage_partial,
    false
  );
  assert.ok(milestones.rows.some((row) => row.namespace === 'guest' && row.person_id === SAME_ID));
  await service.scrubVoice(cutoff, AS_OF);
  await service.scrubActivity('2026-11-03', AS_OF);
  assert.deepEqual((await readGroups()).rows, stored.rows);
  assert.deepEqual((await readMilestones()).rows, milestones.rows);
  assert.equal(
    (
      await pool.query<{ count: number }>(
        `SELECT count(*)::int AS count FROM voice_sessions WHERE metrics_room_kind = 'temporary_main' AND room_id IS NULL`
      )
    ).rows[0]?.count,
    2
  );
});

test(
  'each scrub requires its own cutoff in both current repositories and SQL from the previous release',
  { skip },
  async (t) => {
    const { pool } = await setup(t);
    await seedIdentifiableDetail(pool);
    const voice = createVoiceSessionRepository({ pool });
    const activity = createActivityRepository({ pool });
    const cutoff = new Date('2026-11-01T21:00:00Z');
    const day = '2026-11-02';
    await assert.rejects(voice.forgetRoomsBefore(cutoff), /materialized/);
    await assert.rejects(voice.forgetAccountsBefore(day), /materialized/);
    await assert.rejects(activity.forgetBefore(day), /materialized/);
    await assert.rejects(pool.query(roomSql, [cutoff]), /materialized/);
    await assert.rejects(pool.query(accountSql, [day]), /materialized/);
    await assert.rejects(pool.query(daySql, [day]), /materialized/);

    const transaction = kyselyOn(pool).transaction();
    await transaction.execute((trx) => materializeHistory(trx, { voiceBefore: cutoff, asOf: AS_OF }));
    assert.equal((await pool.query(roomSql, [cutoff])).rowCount, 2);
    await assert.rejects(pool.query(roomSql, [new Date(cutoff.getTime() + 1)]), /materialized/);
    await assert.rejects(pool.query(accountSql, [day]), /materialized/);
    await assert.rejects(pool.query(daySql, [day]), /materialized/);

    await transaction.execute((trx) => materializeHistory(trx, { activityBefore: day, asOf: AS_OF }));
    assert.equal((await pool.query(accountSql, [day])).rowCount, 2);
    assert.equal((await pool.query(daySql, [day])).rowCount, 1);
    await assert.rejects(pool.query(accountSql, ['2026-11-03']), /materialized/);
    await assert.rejects(pool.query(daySql, ['2026-11-03']), /materialized/);
  }
);

test('failed materialization rolls back both scrubs and the legacy roll-up', { skip }, async (t) => {
  const { pool } = await setup(t);
  await seedIdentifiableDetail(pool);
  await pool.query('ALTER TABLE metrics_history_guard ADD CONSTRAINT fixture_failure CHECK (false) NOT VALID');
  const service = createMetricsHistoryService({ pool });
  await assert.rejects(service.scrubVoice(new Date('2026-11-01T21:00:00Z'), AS_OF), /fixture_failure/);
  await assert.rejects(service.scrubActivity('2026-11-02', AS_OF), /fixture_failure/);
  const remaining = await pool.query<{
    rooms: number;
    accounts: number;
    days: number;
    product: number;
    milestones: number;
  }>(
    `SELECT (SELECT count(*)::int FROM voice_sessions WHERE room_id IS NOT NULL) AS rooms,
    (SELECT count(*)::int FROM voice_sessions WHERE user_id IS NOT NULL) AS accounts,
    (SELECT count(*)::int FROM user_activity_days) AS days, (SELECT count(*)::int FROM product_days) AS product,
    (SELECT count(*)::int FROM metrics_person_milestones) AS milestones`
  );
  assert.deepEqual(remaining.rows, [{ rooms: 3, accounts: 2, days: 2, product: 0, milestones: 0 }]);
});

test(
  'a guest closing after freeze marks the affected day, week and cohort voice coverage once',
  { skip },
  async (t) => {
    const { pool } = await setup(t);
    await seedIdentifiableDetail(pool);
    const service = createMetricsHistoryService({ pool });
    const cutoff = new Date('2026-11-01T21:00:00Z');
    const day = '2026-11-02';
    const guestA = stay('late', 'guest-a', '2026-10-28T15:00:00Z', 900);
    // A closes before materialization. B closes after it and would have made this a live group.
    await createVoiceSessionRepository({ pool }).recordSessions([guestA]);
    await service.scrubVoice(cutoff, AS_OF);
    await service.scrubActivity(day, AS_OF);
    const guest = stay('late', 'guest-b', '2026-10-28T15:00:00Z', 900);
    await createVoiceSessionRepository({ pool }).recordSessions([guest]);
    await pool.query(`INSERT INTO user_activity_days (user_id, day) VALUES ('member','2026-10-28')`);
    await assert.rejects(
      pool.query('UPDATE voice_sessions SET room_id=NULL, guest_id=NULL WHERE room_id=$1', ['late']),
      /materialized/
    );
    await assert.rejects(pool.query('DELETE FROM user_activity_days WHERE day < $1::date', [day]), /materialized/);

    assert.equal(await service.scrubVoice(cutoff, AS_OF), 1);
    await service.scrubActivity(day, AS_OF);
    assert.equal(
      (await pool.query('SELECT first_voice_at FROM metrics_person_milestones WHERE person_id=$1', [guest.guestId]))
        .rowCount,
      1
    );
    const dirty = await pool.query<{ voice_dirty: boolean; activity_dirty: boolean }>(
      'SELECT voice_dirty, activity_dirty FROM metrics_history_guard'
    );
    assert.deepEqual(dirty.rows, [{ voice_dirty: false, activity_dirty: false }]);
    await service.scrubVoice(cutoff, AS_OF);
    const late = async (table: string, period: 'day' | 'week', date: string) =>
      (
        await pool.query<{ coverage: { late_records: number; sources: Record<string, string>; partial: boolean } }>(
          `SELECT coverage FROM ${table} WHERE ${period} = $1`,
          [date]
        )
      ).rows[0]?.coverage;
    const week = await pool.query<{ room_count: number }>(
      'SELECT room_count FROM metrics_live_group_weeks WHERE week = $1',
      ['2026-10-26']
    );
    assert.equal(week.rows[0]?.room_count, 0);
    const group = await late('metrics_live_group_weeks', 'week', '2026-10-26');
    assert.equal(group?.late_records, 1);
    assert.equal(group.sources.voice, 'partial');
    assert.equal(group.partial, true);
    const affected = await pool.query<{ count: number }>(`SELECT count(*)::int AS count FROM metrics_meaningful_days
    WHERE day BETWEEN '2026-10-28' AND '2026-11-26'
      AND coverage->>'late_records' = '1' AND coverage#>>'{sources,voice}' = 'partial'`);
    assert.equal(affected.rows[0]?.count, 30);
    assert.equal((await late('metrics_meaningful_days', 'day', '2026-11-27'))?.late_records, undefined);
    const connected = await late('metrics_connected_days', 'day', '2026-10-28');
    assert.equal(connected?.late_records, 1);
    assert.equal(connected.sources.socket, 'partial');
    assert.equal((await late('metrics_connected_days', 'day', '2026-11-26'))?.late_records, undefined);
    const cohort = await late('metrics_retention_weeks', 'week', '2026-10-26');
    assert.equal(cohort?.late_records, 1);
    assert.equal(cohort.sources.voice, 'partial');
  }
);

test('a late registration-day socket mark leaves frozen metrics intact when it adds no input', { skip }, async (t) => {
  const { pool } = await setup(t);
  await pool.query(`INSERT INTO users (id, login, password_hash, created_at)
    VALUES ('registered','registered','x','2026-10-28T15:00:00Z')`);
  const cutoff = new Date('2026-11-01T21:00:00Z');
  const day = '2026-11-02';
  const db = kyselyOn(pool);
  // Freeze voice metrics first, with no connected windows to change.
  await db.transaction().execute((trx) => materializeHistory(trx, { voiceBefore: cutoff, asOf: AS_OF }));
  await pool.query(`INSERT INTO user_activity_days (user_id, day) VALUES ('registered','2026-10-28')`);
  assert.equal((await pool.query('SELECT 1 FROM user_activity_days WHERE metrics_late')).rowCount, 1);
  await createMetricsHistoryService({ pool }).scrubActivity(day, AS_OF);
  const touched = await pool.query<{
    coverage: Json;
  }>(`SELECT coverage FROM metrics_retention_weeks WHERE coverage ? 'late_records'
    UNION ALL SELECT coverage FROM metrics_connected_days WHERE coverage ? 'late_records'
    UNION ALL SELECT coverage FROM metrics_meaningful_days WHERE coverage ? 'late_records'
    UNION ALL SELECT coverage FROM metrics_live_group_weeks WHERE coverage ? 'late_records'`);
  assert.equal(touched.rowCount, 0);
});

test('a late duplicate tab wholly within a known stay changes no normalized inputs', { skip }, async (t) => {
  const { pool } = await setup(t);
  const original = stay('late', 'same-tab-person', '2026-10-28T15:00:00Z', 900);
  const sessions = createVoiceSessionRepository({ pool });
  await sessions.recordSessions([original]);
  const cutoff = new Date('2026-11-01T21:00:00Z');
  await kyselyOn(pool)
    .transaction()
    .execute((trx) => materializeHistory(trx, { voiceBefore: cutoff, asOf: AS_OF }));
  await sessions.recordSessions([stay('late', 'same-tab-person', original.joinedAt + 1_000, 899)]);
  assert.equal((await pool.query('SELECT 1 FROM voice_sessions WHERE metrics_late')).rowCount, 1);
  await createMetricsHistoryService({ pool }).scrubVoice(cutoff, AS_OF);
  const touched = await pool.query<{
    coverage: Json;
  }>(`SELECT coverage FROM metrics_live_group_weeks WHERE coverage ? 'late_records'
    UNION ALL SELECT coverage FROM metrics_meaningful_days WHERE coverage ? 'late_records'
    UNION ALL SELECT coverage FROM metrics_retention_weeks WHERE coverage ? 'late_records'`);
  assert.equal(touched.rowCount, 0);
});

test('both scrubs clip long stays to seven confirmed days and keep the actual last sighting', { skip }, async (t) => {
  const { pool } = await setup(t);
  await pool.query(`INSERT INTO users (id, login, password_hash, created_at)
    VALUES ('member','member','x','2026-10-12')`);
  const closure = {
    ...stay('long', 'long-stay', '2026-10-28T20:55:00Z', 65 * 86_400),
    admissionTracked: true,
    admittedAt: Date.parse('2026-10-28T21:00:00Z'),
    metricsLeftAt: Date.parse('2027-01-01T20:50:00Z')
  };
  const member = { ...closure, guestId: null, userId: 'member' };
  await createVoiceSessionRepository({ pool }).recordSessions([closure, member]);
  const service = createMetricsHistoryService({ pool });
  const cutoff = new Date('2026-11-01T21:00:00Z');
  const asOf = new Date('2027-02-02T21:00:00Z');
  await service.scrubActivity('2026-11-02', asOf);
  assert.equal(
    (
      await pool.query<{ hours: number }>(`
    SELECT voice_account_hours::float8 AS hours FROM product_days WHERE day = '2026-10-28'
  `)
    ).rows[0]?.hours,
    65 * 24
  );
  assert.equal(await service.scrubVoice(cutoff, asOf), 2);
  const rows = await pool.query<{ room_id: string | null; user_id: string | null; guest_id: string | null }>(
    'SELECT room_id, user_id, guest_id FROM voice_sessions'
  );
  assert.deepEqual(rows.rows, [
    { room_id: null, user_id: null, guest_id: null },
    { room_id: null, user_id: null, guest_id: null }
  ]);
  assert.deepEqual(
    (await pool.query<{ total: number }>('SELECT sum(overlap_seconds)::integer AS total FROM metrics_live_group_weeks'))
      .rows,
    [{ total: 604_800 }]
  );
  assert.deepEqual(
    (
      await pool.query<{ dau: number }>(`
    SELECT dau FROM metrics_meaningful_days WHERE day BETWEEN '2026-11-04' AND '2026-11-05' ORDER BY day
  `)
    ).rows,
    [{ dau: 2 }, { dau: 0 }]
  );
  const { rows: milestones } = await pool.query<{ last_seen_at: Date }>(
    'SELECT last_seen_at FROM metrics_person_milestones WHERE person_id = $1',
    [closure.guestId]
  );
  assert.equal(milestones[0]?.last_seen_at.getTime(), closure.metricsLeftAt);
});

test('a later cohort keeps W1 from a clipped stay scrubbed with the preceding Sunday', { skip }, async (t) => {
  const { pool } = await setup(t);
  const guest = 'sunday-join';
  const closed = stay('long', guest, '2026-11-01T23:59:00+03:00', 8 * 86_400);
  await createVoiceSessionRepository({ pool }).recordSessions([
    {
      ...closed,
      admissionTracked: true,
      admittedAt: Date.parse('2026-11-02T00:01:00+03:00'),
      metricsLeftAt: closed.leftAt
    }
  ]);
  const history = createMetricsHistoryService({ pool });
  assert.equal(await history.scrubVoice(new Date('2026-11-02T00:00:00+03:00'), AS_OF), 1);
  assert.deepEqual(
    (
      await pool.query<{ cohort_size: number; w1: number | null }>(
        "SELECT cohort_size, w1 FROM metrics_retention_weeks WHERE week = '2026-11-02'"
      )
    ).rows,
    [{ cohort_size: 1, w1: 1 }]
  );
  assert.equal((await pool.query('SELECT 1 FROM voice_sessions WHERE guest_id = $1', [guestId(guest)])).rowCount, 0);
});

test(
  'the two cleanup transactions wait for the same advisory lock and retain the other cutoff',
  { skip },
  async (t) => {
    const { pool } = await setup(t);
    await seedIdentifiableDetail(pool);
    const blocker = await pool.connect();
    await blocker.query('BEGIN');
    await lockXact(kyselyOn(blocker), lockKeys.metricsHistory);
    const guest = randomUUID();
    await blocker.query(
      `INSERT INTO voice_sessions (room_id, guest_id, joined_at, left_at)
       VALUES ('pre-snapshot', $1, '2026-10-28T15:00:00Z', '2026-10-28T15:15:00Z')`,
      [guest]
    );
    const service = createMetricsHistoryService({ pool });
    const cutoff = new Date('2026-11-01T21:00:00Z');
    const sweeps = Promise.allSettled([service.scrubVoice(cutoff, AS_OF), service.scrubActivity('2026-11-02', AS_OF)]);
    try {
      const deadline = Date.now() + 5000;
      let waiting = 0;
      while (waiting < 2 && Date.now() < deadline) {
        const locks = await pool.query<{
          count: number;
        }>(`SELECT count(*)::int AS count FROM pg_locks WHERE locktype = 'advisory'
        AND NOT granted AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`);
        waiting = locks.rows[0]?.count ?? 0;
        if (waiting < 2) await new Promise((resolve) => setTimeout(resolve, 10));
      }
      assert.equal(waiting, 2);
      assert.equal((await pool.query('SELECT * FROM metrics_history_guard')).rowCount, 0);
    } finally {
      await blocker.query('COMMIT');
      blocker.release();
      assert.deepEqual(await sweeps, [
        { status: 'fulfilled', value: 3 },
        { status: 'fulfilled', value: undefined }
      ]);
    }
    assert.equal(
      (
        await pool.query('SELECT 1 FROM metrics_person_milestones WHERE namespace = $1 AND person_id = $2', [
          'guest',
          guest
        ])
      ).rowCount,
      1
    );
    const guard = await pool.query<{ voice_before: Date; day: string }>(
      `SELECT voice_before, to_char(activity_before, 'YYYY-MM-DD') AS day FROM metrics_history_guard`
    );
    assert.deepEqual(guard.rows, [{ voice_before: cutoff, day: '2026-11-02' }]);
  }
);

test('rollback and reapply preserve history, the old scrub guard and account erasure', { skip }, async (t) => {
  const { pool, databaseUrl } = await setup(t);
  await seedIdentifiableDetail(pool);
  const cutoff = new Date('2026-11-01T21:00:00Z');
  const day = '2026-11-02';
  const lastDay = '2026-11-03';
  const lastCutoff = new Date('2026-11-02T21:00:00Z');
  const db = kyselyOn(pool);
  await db
    .transaction()
    .execute((trx) => materializeHistory(trx, { voiceBefore: lastCutoff, activityBefore: lastDay, asOf: AS_OF }));
  const aggregates = () =>
    pool.query<{ groups: Json; meaningful: Json; connected: Json; cohorts: Json }>(`SELECT
    (SELECT jsonb_agg(g ORDER BY week) FROM metrics_live_group_weeks g) AS groups,
    (SELECT jsonb_agg(d ORDER BY day) FROM metrics_meaningful_days d) AS meaningful,
    (SELECT jsonb_agg(c ORDER BY day) FROM metrics_connected_days c) AS connected,
    (SELECT jsonb_agg(r ORDER BY week) FROM metrics_retention_weeks r) AS cohorts`);
  const frozen = (await aggregates()).rows;
  const milestones = () =>
    pool.query<Selectable<MetricsPersonMilestones>>(
      'SELECT * FROM metrics_person_milestones ORDER BY namespace, person_id'
    );
  const preserved = (await milestones()).rows;
  assert.equal(preserved.length, 2);

  async function checkOldRelease(fixture: string) {
    await pool.query(`INSERT INTO users (id, login, password_hash) VALUES ($1, $1, 'x')`, [fixture]);
    await pool.query(
      `INSERT INTO voice_sessions (room_id, user_id, client, joined_at, left_at) VALUES
      ('old-write',$1,'browser','2027-01-05T10:00:00Z','2027-01-05T10:01:00Z')`,
      [fixture]
    );
    await pool.query(`INSERT INTO user_activity_days (user_id, day) VALUES ($1,'2027-01-05')`, [fixture]);
    await assert.rejects(pool.query(roomSql, [new Date('2027-01-06T00:00:00Z')]), /materialized/);
    await assert.rejects(pool.query(accountSql, ['2027-01-06']), /materialized/);
    await assert.rejects(pool.query(daySql, ['2027-01-06']), /materialized/);

    // The old erasure path deletes detail before setting the final marker.
    await pool.query(
      `INSERT INTO metrics_person_milestones SELECT 'account', $1,
        first_seen_at, first_voice_at, registered_at, last_seen_at, coverage_partial, source_from, source_through
        FROM metrics_person_milestones WHERE namespace = 'account' AND person_id = 'member'`,
      [fixture]
    );
    await db.transaction().execute(async (trx) => {
      await trx.updateTable('users').set({ deletion_requested_at: AS_OF }).where('id', '=', fixture).execute();
      await trx.deleteFrom('voice_sessions').where('user_id', '=', fixture).execute();
      await trx.deleteFrom('user_activity_days').where('user_id', '=', fixture).execute();
      await trx.updateTable('users').set({ deleted_at: AS_OF }).where('id', '=', fixture).execute();
    });
    assert.deepEqual((await milestones()).rows, preserved);
    assert.deepEqual((await aggregates()).rows, frozen);
  }

  await rollBackThrough(databaseUrl, '20261208120000_materialize_metrics_history');
  assert.deepEqual((await aggregates()).rows, frozen);
  assert.deepEqual((await milestones()).rows, preserved);
  await checkOldRelease('rollback-erasure');
  assert.equal((await pool.query(roomSql, [cutoff])).rowCount, 2);
  assert.equal((await pool.query(accountSql, [day])).rowCount, 2);
  assert.equal((await pool.query(daySql, [day])).rowCount, 1);

  await runMigrations({ databaseUrl, logger: SILENT });
  await checkOldRelease('reapplied-erasure');
  assert.equal((await pool.query(roomSql, [lastCutoff])).rowCount, 1);
  assert.equal((await pool.query(accountSql, [lastDay])).rowCount, 1);
  assert.equal((await pool.query(daySql, [lastDay])).rowCount, 1);
  assert.deepEqual((await aggregates()).rows, frozen);
  assert.deepEqual((await milestones()).rows, preserved);
});

test('each scrub advances its exact cutoff and reuses a complete snapshot for that cutoff', { skip }, async (t) => {
  const { pool } = await setup(t);
  await seedIdentifiableDetail(pool);
  await pool.query(`
    UPDATE voice_sessions SET joined_at = '2026-11-01T21:00:30Z' WHERE joined_at = '2026-11-01T21:00:00Z'
  `);
  const service = createMetricsHistoryService({ pool });
  await service.scrubVoice(new Date('2026-11-01T21:00:00Z'), AS_OF);
  const later = new Date(AS_OF.getTime() + 60_000);
  const guard = () =>
    pool.query<{ as_of: Date; voice_before: Date; activity_before: string | null }>(
      "SELECT as_of, voice_before, to_char(activity_before, 'YYYY-MM-DD') AS activity_before FROM metrics_history_guard"
    );
  assert.deepEqual((await guard()).rows, [
    { as_of: AS_OF, voice_before: new Date('2026-11-01T21:00:00Z'), activity_before: null }
  ]);
  assert.equal(await service.scrubVoice(new Date('2026-11-01T21:00:10Z'), later), 0);
  assert.deepEqual((await guard()).rows[0]?.as_of, AS_OF);
  assert.equal(await service.scrubVoice(new Date('2026-11-01T21:01:00Z'), later), 1);
  await service.scrubActivity('2026-11-03', later);
  assert.deepEqual((await guard()).rows, [
    { as_of: later, voice_before: new Date('2026-11-01T21:01:00Z'), activity_before: '2026-11-03' }
  ]);
  assert.equal((await pool.query('SELECT 1 FROM user_activity_days')).rowCount, 0);
  assert.equal((await pool.query('SELECT 1 FROM voice_sessions WHERE user_id IS NOT NULL')).rowCount, 0);
  const report = await service.dryRun(new Date('2026-11-01T21:00:00Z'));
  assert.equal(report.scrub.canProceed, true);
  assert.equal(report.materializeThrough, null);
});

test('dry run previews the cutoff using current detail and shows frozen rows as stored', { skip }, async (t) => {
  const { pool } = await setup(t);
  const service = createMetricsHistoryService({ pool, now: () => AS_OF.getTime() });
  const sessions = createVoiceSessionRepository({ pool });
  const early = new Date('2026-10-25T21:00:00Z');
  const later = new Date('2026-11-01T21:00:00Z');
  await sessions.recordSessions([
    stay('frozen', 'frozen-a', '2026-10-20T12:00:00Z', 900),
    stay('frozen', 'frozen-b', '2026-10-20T12:00:00Z', 900),
    stay('later', 'later-a', '2026-10-28T12:00:00Z', 900),
    stay('later', 'later-b', '2026-10-28T12:00:00Z', 900),
    stay('default', 'default-a', '2026-11-18T12:00:00Z', 900),
    stay('default', 'default-b', '2026-11-18T12:00:00Z', 900)
  ]);
  await service.scrubVoice(early, AS_OF);
  await sessions.recordSessions([
    stay('late', 'late-room-a', '2026-10-20T12:00:00Z', 900),
    stay('late', 'late-room-b', '2026-10-20T12:00:00Z', 900)
  ]);
  const report = await service.dryRun(later);
  const defaultReport = await service.dryRun();
  assert.deepEqual(report.scrub, { canProceed: true, reason: null });
  assert.deepEqual(report.asOf, AS_OF);
  assert.deepEqual(report.voiceBefore, later);
  assert.deepEqual(
    report.groups.map(({ week }) => week),
    ['2026-10-26']
  );
  assert.ok(defaultReport.groups.some(({ week }) => week === '2026-11-16'));
  assert.equal(report.weeklyTotals.at(-1)?.week, '2027-02-15');
  const frozen = report.weeklyTotals.find((row) => row.week === '2026-10-19');
  assert.equal(frozen?.frozen, true);
  assert.equal(frozen.room_count, 1);
  assert.equal(frozen.unknown_person_stays, 0);
  assert.equal(report.weeklyTotals.find((row) => row.week === '2026-11-16')?.frozen, false);
  assert.equal(report.weeklyTotals.find((row) => row.week === '2026-11-16')?.room_count, 1);
  assert.equal((await pool.query(`SELECT 1 FROM metrics_live_group_weeks WHERE week >= '2026-11-02'`)).rowCount, 0);
});

test('a long stay outside the exact cutoff leaves its later group and quality periods live', { skip }, async (t) => {
  const { pool } = await setup(t);
  await createVoiceSessionRepository({ pool }).recordSessions([
    stay('long', null, '2027-01-04T12:00:00Z', 45 * 86_400)
  ]);
  const service = createMetricsHistoryService({ pool });
  assert.equal(await service.scrubVoice(new Date('2027-01-04T00:00:00Z'), new Date('2027-04-15T12:00:00Z')), 0);
  const { rows } = await pool.query<{ groups: number; quality: number }>(`
    SELECT (SELECT count(*)::int FROM metrics_live_group_weeks WHERE week = '2027-02-15') AS groups,
      (SELECT count(*)::int FROM metrics_voice_quality_days WHERE day BETWEEN '2027-02-15' AND '2027-02-18') AS quality
  `);
  assert.deepEqual(rows, [{ groups: 0, quality: 0 }]);
});

test('call answered always uses the first joint connection with approximate coverage', { skip }, async (t) => {
  const { pool } = await setup(t);
  await seedIdentifiableDetail(pool);
  await pool.query(`INSERT INTO users (id, login, password_hash, created_at)
    VALUES ('callee','callee','x','2026-10-12')`);
  const placed = Date.parse('2026-10-28T20:59:40Z');
  const accepted = new Date('2026-10-28T20:59:59Z');
  const { callId } = await seedVoiceCall(pool, 'member', 'callee', placed);
  await pool.query(
    `UPDATE room_rings SET call_phase='connecting', attempt_result='accepted', call_revision=2
    WHERE id=$1`,
    [callId]
  );
  await pool.query(
    `INSERT INTO direct_messages (id, sender_id, recipient_id, body, metadata, created_at)
    SELECT invite_message_id, caller_user_id, recipient_user_id, '', jsonb_build_object('kind','voice-call',
      'call',jsonb_build_object('callId',id,'firstConnectedAt',extract(epoch FROM '2026-10-28T21:00:03Z'::timestamptz)*1000)),
      started_at FROM room_rings WHERE id=$1`,
    [callId]
  );
  // The retry moved available_at. The deadline still identifies the original acceptance timestamp.
  await pool.query(
    `INSERT INTO ring_delivery_outbox
    (ring_id, purpose, kind, revision, attempt, recipient_user_id, available_at, deadline)
    VALUES ($1,'voice-call','call-dismissal',2,1,'callee',$2::timestamptz + interval '4 seconds',$2::timestamptz + interval '5 minutes')`,
    [callId, accepted]
  );
  const service = createMetricsHistoryService({ pool, now: () => AS_OF.getTime() });
  const cutoff = new Date('2026-11-01T21:00:00Z');
  const report = await service.dryRun(cutoff);
  const placedDay = report.days.find((row) => row.day === '2026-10-28');
  assert.deepEqual(placedDay?.actions.dau.call_placed, { people: 1, accounts: 1 });
  assert.deepEqual(placedDay.actions.dau.call_answered, { people: 0, accounts: 0 });
  assert.equal(placedDay.coverage.dau.sources.calls, 'approximate');
  const connectedDay = report.days.find((row) => row.day === '2026-10-29');
  assert.deepEqual(connectedDay?.actions.dau.call_answered, { people: 1, accounts: 1 });
  assert.equal(connectedDay.coverage.dau.sources.calls, 'approximate');
  await pool.query('DELETE FROM ring_delivery_outbox WHERE ring_id = $1', [callId]);
  assert.deepEqual(await service.dryRun(cutoff), report);
});

test('guest erasure removes only that guest and survives another materialization', { skip }, async (t) => {
  const { pool } = await setup(t);
  await seedIdentifiableDetail(pool);
  const sessions = createVoiceSessionRepository({ pool });
  const guest = stay('guest-room', 'same', '2026-11-05T10:00:00Z', 60);
  await sessions.recordSessions([guest]);
  await pool.query(`INSERT INTO users (id, login, password_hash, created_at) VALUES ($1,'same','x','2026-10-12')`, [
    SAME_ID
  ]);
  await pool.query(
    `INSERT INTO voice_sessions (room_id, user_id, guest_id, joined_at, left_at) VALUES
      ('account-stay', $1, $2, '2026-11-05T10:00:00Z', '2026-11-05T10:01:00Z')`,
    [SAME_ID, SAME_ID]
  );
  const service = createMetricsHistoryService({ pool });
  await service.scrubVoice(new Date('2026-11-02T00:00:00Z'), AS_OF);
  const people = () =>
    pool.query<{ namespace: string }>(
      'SELECT namespace FROM metrics_person_milestones WHERE person_id = $1 ORDER BY namespace',
      [SAME_ID]
    );
  assert.deepEqual(
    (await people()).rows.map((row) => row.namespace),
    ['account', 'guest']
  );
  assert.deepEqual(await eraseGuestMetrics(kyselyOn(pool), SAME_ID.toUpperCase()), { stays: 1, milestones: 1 });
  assert.deepEqual(await eraseGuestMetrics(kyselyOn(pool), SAME_ID), { stays: 0, milestones: 0 });
  const surviving = await pool.query<{ user_id: string }>('SELECT user_id FROM voice_sessions WHERE guest_id = $1', [
    SAME_ID
  ]);
  assert.deepEqual(surviving.rows, [{ user_id: SAME_ID }]);
  const oldClosure = stay('late-erased-stay', 'same', '2026-11-06T10:00:00Z', 120);
  const tombstone = await pool.query<{ erased_at: Date; guest_hash: string }>(
    "SELECT erased_at, encode(guest_hash, 'hex') AS guest_hash FROM metrics_guest_erasures"
  );
  assert.equal(tombstone.rows[0]?.guest_hash, createHash('sha256').update(SAME_ID).digest('hex'));
  await sessions.recordSessions([
    {
      ...oldClosure,
      leftAt: Date.now() + 1_000,
      events: [{ kind: 'screen_on', at: oldClosure.joinedAt }]
    },
    stay('other-stay-in-batch', 'unrelated', oldClosure.joinedAt, 60)
  ]);
  // The old release also writes stays and their quality events in one batch.
  const oldStayId = randomUUID();
  await kyselyOn(pool)
    .transaction()
    .execute(async (trx) => {
      await trx
        .insertInto('voice_sessions')
        .values({
          id: oldStayId,
          room_id: 'old-late-erased-stay',
          guest_id: SAME_ID,
          joined_at: new Date(oldClosure.joinedAt),
          left_at: new Date()
        })
        .execute();
      await trx
        .insertInto('voice_call_events')
        .values({
          stay_id: oldStayId,
          at: new Date(oldClosure.joinedAt),
          kind: 'screen_on'
        })
        .execute();
    });
  assert.equal((await pool.query('SELECT 1 FROM voice_call_events WHERE stay_id = $1', [oldStayId])).rowCount, 0);
  assert.equal(
    (await pool.query('SELECT 1 FROM voice_sessions WHERE guest_id = $1 AND user_id IS NULL', [SAME_ID])).rowCount,
    0
  );
  assert.equal((await pool.query("SELECT 1 FROM voice_sessions WHERE room_id = 'other-stay-in-batch'")).rowCount, 1);
  await service.scrubVoice(new Date('2026-11-08T00:00:00Z'), AS_OF);
  assert.deepEqual(
    (await people()).rows.map((row) => row.namespace),
    ['account']
  );
  assert.equal(
    (await pool.query('SELECT 1 FROM metrics_person_milestones WHERE person_id = $1', [VISITOR_ID])).rowCount,
    1
  );
  assert.ok(tombstone.rows[0]);
  await sessions.recordSessions([stay('new-guest-stay', 'same', tombstone.rows[0].erased_at.getTime() + 1, 60)]);
  assert.equal(
    (await pool.query('SELECT 1 FROM voice_sessions WHERE guest_id = $1 AND user_id IS NULL', [SAME_ID])).rowCount,
    1
  );
});

test('guest erasure CLI requires exactly one UUID and reports counts', async (t) => {
  const script = fileURLToPath(new URL('../../../src/scripts/metrics-erase-guest.ts', import.meta.url));
  const run = (args: string[], databaseUrl?: string) =>
    spawnSync(process.execPath, [script, ...args], {
      encoding: 'utf8',
      env: { ...process.env, DATABASE_URL: databaseUrl ?? '' }
    });
  for (const args of [[], ['not-a-uuid'], [SAME_ID, 'extra']]) {
    const result = run(args);
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
    assert.equal(result.stderr.trim(), 'Expected exactly one guest UUID');
  }
  if (!skip) {
    const { databaseUrl } = await setup(t);
    const result = run([SAME_ID], databaseUrl);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout.trim(), '{"stays":0,"milestones":0}');
  }
});

test('a widget room-week uses the stay category after the room row is gone', { skip }, async (t) => {
  const { pool } = await setup(t);
  await pool.query(
    `INSERT INTO voice_sessions (room_id, room_kind, guest_id, joined_at, left_at) VALUES
    ('gone-widget', 'widget', $1, '2026-10-20T12:00:00Z', '2026-10-20T12:15:00Z'),
    ('gone-widget', 'widget', $2, '2026-10-20T12:00:00Z', '2026-10-20T12:15:00Z'),
    ('gone-main', 'main', $1, '2026-10-20T12:00:00Z', '2026-10-20T12:15:00Z'),
    ('gone-main', 'main', $2, '2026-10-20T12:00:00Z', '2026-10-20T12:15:00Z')`,
    [guestId('widget-a'), guestId('widget-b')]
  );
  const service = createMetricsHistoryService({ pool, now: () => AS_OF.getTime() });
  const report = await service.dryRun(new Date('2026-11-01T21:00:00Z'));
  const week = report.groups.find((row) => row.week === '2026-10-19');
  assert.equal(week?.room_count, 2);
  assert.deepEqual(week.room_kinds.widget, { rooms: 1, people: 2, overlapSeconds: 900 });
  assert.deepEqual(week.room_kinds.unknown, { rooms: 1, people: 2, overlapSeconds: 900 });
});
