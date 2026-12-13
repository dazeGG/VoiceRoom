import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import test from 'node:test';
import { setTimeout } from 'node:timers/promises';
import { Pool } from 'pg';
import { sql, TableNode } from 'kysely';
import { Registered, SignedIn } from '@voiceroom/shared/contracts/account';
import { Done, Failure } from '@voiceroom/shared/contracts/http';
import { RoomCreated, RoomPeers } from '@voiceroom/shared/contracts/rooms';
import { createUserRepository } from '../../../src/domains/account/user.repository.ts';
import {
  captureRegistration,
  recordConversionIntake,
  recordRoomCreator,
  recordVoiceAttempt,
  recordWeakLink
} from '../../../src/domains/admin/metrics-conversion.repository.ts';
import { identityResolver } from '../../../src/domains/admin/metrics-conversion.policy.ts';
import { eraseGuestMetrics } from '../../../src/domains/admin/metrics-history.repository.ts';
import { createMetricsHistoryService } from '../../../src/domains/admin/metrics-history.service.ts';
import { DAY_MS } from '../../../src/domains/admin/metrics-calendar.policy.ts';
import { createVoiceSessionRepository } from '../../../src/domains/rooms/voice-session.repository.ts';
import { kyselyOn } from '../../../src/platform/db/kysely.ts';
import { runMigrations } from '../../../src/lib/migrate.ts';
import { lockKeys, lockXact } from '../../../src/platform/db/locks.ts';
import { createMetricsReportService } from '../../../src/domains/admin/metrics-report.service.ts';
import { createTestDatabase } from '../../db-harness.ts';
import { cookieFrom, getJson, postJson, startApiServer } from '../../fakes/server-process.ts';

const skip = !process.env.TEST_DATABASE_URL;
const password = 'conversion-password';

async function waitForBlockedWrite(pool: Pool, table: string) {
  for (let attempt = 0; attempt < 120; attempt++) {
    const waiting = await pool.query<{ waiting: number }>(
      'SELECT 1 AS waiting FROM pg_locks WHERE relation = $1::regclass AND mode = $2 AND NOT granted',
      [table, 'RowExclusiveLock']
    );
    if (waiting.rowCount) return;
    await setTimeout(10);
  }
  assert.fail(`no writer reached the gate on ${table}`);
}

test('a concurrent guest erasure wins before registration reads any claim inputs', { skip }, async (t) => {
  const { pool, cleanup } = await createTestDatabase(t);
  t.after(cleanup);
  const db = kyselyOn(pool);
  const guestId = randomUUID();
  const started = Date.now();
  await recordConversionIntake(
    db,
    { namespace: 'guest', person_id: guestId },
    { kind: 'link_open', roomId: 'before-erasure' },
    'before-erasure',
    new Date(started - 60_000),
    'test-address'
  );
  const gate = await pool.connect();
  const users = createUserRepository({ pool });
  let erasure: ReturnType<typeof eraseGuestMetrics> | undefined;
  try {
    await gate.query('BEGIN');
    // Let erasure take its guest lock, then pause immediately before the tombstone write.
    await gate.query('LOCK TABLE metrics_guest_erasures IN SHARE MODE');
    erasure = eraseGuestMetrics(db, guestId);
    await waitForBlockedWrite(pool, 'metrics_guest_erasures');
    const account = await users.createUser({ login: 'racing-claim', password, metricsGuestId: guestId, now: started });
    assert.equal(account.status, 'created');
    assert.equal(account.guestIdClaimed, false);
    assert.ok(account.user);
    assert.deepEqual(await db.selectFrom('metrics_strong_links').selectAll().execute(), []);
    assert.deepEqual(
      await db.selectFrom('metrics_person_milestones').selectAll().where('person_id', '=', account.user.id).execute(),
      []
    );
  } finally {
    await gate.query('COMMIT');
    gate.release();
    await erasure;
  }
  // Even if an earlier writer has left a stale observation, the committed
  // tombstone must be checked before using any of that guest's input.
  await db
    .insertInto('metrics_person_milestones')
    .values({
      namespace: 'guest',
      person_id: guestId,
      first_seen_at: new Date(started - 60_000),
      last_seen_at: new Date(started),
      source_from: new Date(started - 60_000),
      source_through: new Date(started),
      coverage_partial: true
    })
    .execute();
  const stale = await users.createUser({ login: 'stale-claim', password, metricsGuestId: guestId, now: started });
  assert.equal(stale.status, 'created');
  assert.equal(stale.guestIdClaimed, false);
  assert.deepEqual(await db.selectFrom('metrics_strong_links').selectAll().execute(), []);
});

test('erasure cannot commit between claim reads on separate connections', { skip }, async (t) => {
  const { pool, cleanup } = await createTestDatabase(t);
  t.after(cleanup);
  const db = kyselyOn(pool);
  const guestId = randomUUID();
  const accountId = 'claim-reader';
  const registeredAt = new Date();
  const seen = new Date(+registeredAt - 60_000);
  await db
    .insertInto('users')
    .values({
      id: accountId,
      login: accountId,
      password_hash: 'unused',
      created_at: registeredAt
    })
    .execute();
  await recordConversionIntake(
    db,
    { namespace: 'guest', person_id: guestId },
    { kind: 'link_open', roomId: 'room' },
    'room',
    seen,
    'test-address'
  );

  const claimant = await pool.connect();
  const eraser = await pool.connect();
  const reached = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const firstReads = new WeakSet<object>();
  const claimDb = kyselyOn(claimant).withPlugin({
    transformQuery({ node, queryId }) {
      if (
        node.kind === 'SelectQueryNode' &&
        node.from?.froms.some(
          (table) => TableNode.is(table) && table.table.identifier.name === 'metrics_person_milestones'
        )
      )
        firstReads.add(queryId);
      return node;
    },
    async transformResult({ queryId, result }) {
      if (firstReads.has(queryId)) {
        reached.resolve();
        await resume.promise;
      }
      return result;
    }
  });
  let claiming: Promise<boolean> | undefined;
  let erasing: ReturnType<typeof eraseGuestMetrics> | undefined;
  try {
    const { rows } = await eraser.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
    claiming = claimDb.transaction().execute((trx) => captureRegistration(trx, accountId, guestId, registeredAt));
    await Promise.race([reached.promise, claiming.then(() => assert.fail('claim never read the guest milestone'))]);
    let erased = false;
    erasing = eraseGuestMetrics(kyselyOn(eraser), guestId).then((result) => {
      erased = true;
      return result;
    });
    let waiting = false;
    for (let attempt = 0; attempt < 120 && !erased && !waiting; attempt++) {
      const locks = await claimant.query<{ waiting: number }>(
        'SELECT 1 AS waiting FROM pg_locks WHERE pid = $1 AND locktype = $2 AND NOT granted',
        [rows[0]?.pid, 'advisory']
      );
      waiting = Boolean(locks.rowCount);
      if (!waiting) await setTimeout(10);
    }
    assert.equal(waiting, true, 'erasure must wait for the in-progress claim');
    resume.resolve();
    assert.equal(await claiming, true);
  } finally {
    resume.resolve();
    await Promise.allSettled([claiming, erasing]);
    claimant.release();
    eraser.release();
  }
  assert.deepEqual(await db.selectFrom('metrics_strong_links').selectAll().execute(), []);
  const milestone = await db
    .selectFrom('metrics_person_milestones')
    .selectAll()
    .where('namespace', '=', 'account')
    .where('person_id', '=', accountId)
    .executeTakeFirstOrThrow();
  assert.equal(+milestone.first_seen_at, +registeredAt);
  assert.equal(milestone.first_voice_at, null);
});

test('sign-in, registration, room capture and a closing stay complete during materialization', { skip }, async (t) => {
  const { socketPath, databaseUrl, beforeCleanup } = await startApiServer(t, { prefix: 'metrics-snapshot-' });
  const pool = new Pool({ connectionString: databaseUrl });
  beforeCleanup(() => pool.end());
  const db = kyselyOn(pool);
  const history = createMetricsHistoryService({ pool });
  const login = 'materialization-user';
  const created = await postJson(socketPath, '/api/auth/register', Registered, { login, password });
  const guestId = randomUUID();
  const newcomer = randomUUID();
  const stay = createVoiceSessionRepository({ pool });
  const joinedAt = Date.parse('2026-10-28T15:00:00Z');
  const cutoff = new Date('2026-11-02T00:00:00Z');
  const asOf = new Date('2027-02-20T12:00:00Z');
  const gate = await pool.connect();
  let sweep: ReturnType<typeof history.scrubVoice> | undefined;
  try {
    await gate.query('BEGIN');
    await gate.query('LOCK TABLE metrics_live_group_weeks IN SHARE MODE');
    sweep = history.scrubVoice(cutoff, asOf);
    await waitForBlockedWrite(pool, 'metrics_live_group_weeks');

    const prompt = AbortSignal.timeout(1200);
    const exercise = async () => {
      assert.equal((await postJson(socketPath, '/api/auth/login', SignedIn, { login, password, guestId })).status, 200);
      assert.equal(
        (
          await postJson(socketPath, '/api/auth/register', Registered, {
            login: 'during-materialization',
            password,
            guestId: randomUUID()
          })
        ).status,
        201
      );
      const {
        body: { roomId }
      } = await postJson(socketPath, '/api/rooms', RoomCreated, { guestId }, cookieFrom(created.setCookie));
      await stay.recordSessions([
        {
          roomId: 'racing-room',
          userId: null,
          guestId: newcomer,
          guestName: 'racing',
          client: 'browser',
          os: '',
          browser: '',
          ip: '',
          joinedAt,
          leftAt: joinedAt + 90_000
        }
      ]);
      while (!prompt.aborted) {
        const [weak, creator] = await Promise.all([
          db.selectFrom('metrics_weak_links').select('account_id').where('guest_id', '=', guestId).executeTakeFirst(),
          db.selectFrom('metrics_room_creators').select('room_id').where('room_id', '=', roomId).executeTakeFirst()
        ]);
        if (weak && creator) return;
        await setTimeout(10);
      }
      assert.fail('sign-in and creator capture did not complete during the sweep');
    };
    await Promise.race([exercise(), setTimeout(1200).then(() => assert.fail('a product write waited for the sweep'))]);
  } finally {
    await gate.query('COMMIT');
    gate.release();
    if (sweep) assert.equal(await sweep, 0);
  }
  const milestone = () =>
    db
      .selectFrom('metrics_person_milestones')
      .select('first_voice_at')
      .where('person_id', '=', newcomer)
      .executeTakeFirst();
  assert.equal(await milestone(), undefined);
  assert.equal(
    (
      await db
        .selectFrom('voice_sessions')
        .select('metrics_late')
        .where('guest_id', '=', newcomer)
        .executeTakeFirstOrThrow()
    ).metrics_late,
    true
  );
  assert.equal(await history.scrubVoice(cutoff, asOf), 1);
  assert.equal((await milestone())?.first_voice_at?.getTime(), joinedAt);
  const report = createMetricsReportService({ database: () => db, staff: { can: async () => true }, now: () => +asOf });
  const frozen = await report.report('operator', { from: '2026-10-28', to: '2026-10-28' });
  assert.equal(frozen?.activity[0]?.windows.dau.coverage.sources?.voice, 'partial');
  assert.equal(frozen?.quality?.[0]?.coverage.late_records, 1);
});

test('a closure during the product roll-up only adds late coverage to the new aggregates', { skip }, async (t) => {
  const { pool, cleanup } = await createTestDatabase(t);
  t.after(cleanup);
  const db = kyselyOn(pool);
  const day = '2026-10-28';
  const cutoff = '2026-10-29';
  const asOf = new Date('2027-01-27T21:00:00Z');
  const account = 'rollup-race';
  await db
    .insertInto('users')
    .values({
      id: account,
      login: account,
      password_hash: 'unused',
      created_at: new Date('2026-10-12')
    })
    .execute();
  await db.insertInto('user_activity_days').values({ user_id: account, day }).execute();
  const service = createMetricsHistoryService({ pool });
  const gate = await pool.connect();
  let sweep: ReturnType<typeof service.scrubActivity> | undefined;
  try {
    await gate.query('BEGIN');
    await gate.query('LOCK TABLE product_days IN SHARE MODE');
    sweep = service.scrubActivity(cutoff, asOf);
    await waitForBlockedWrite(pool, 'product_days');
    await db
      .insertInto('voice_sessions')
      .values({
        room_id: 'rollup-room',
        user_id: account,
        client: 'browser',
        joined_at: new Date('2026-10-28T15:00:00Z'),
        left_at: new Date(+asOf + 1)
      })
      .execute();
  } finally {
    await gate.query('COMMIT');
    gate.release();
    await sweep;
  }
  const product = () => db.selectFrom('product_days').selectAll().executeTakeFirstOrThrow();
  const before = await product();
  assert.equal(before.voice_joins, 0);
  assert.equal(before.active_accounts, 1);
  await service.scrubActivity(cutoff, asOf);
  await service.scrubActivity(cutoff, asOf);
  assert.deepEqual(await product(), before);
  const replayed = await db.selectFrom('voice_sessions').select('user_id').executeTakeFirstOrThrow();
  assert.equal(replayed.user_id, null);
  const report = createMetricsReportService({ database: () => db, staff: { can: async () => true }, now: () => +asOf });
  const row = (await report.report('operator', { from: day, to: day }))?.activity[0];
  assert.equal(row?.windows.dau.coverage.sources?.voice, 'partial');
  const stored = await db
    .selectFrom('metrics_meaningful_days')
    .select(sql<number>`(coverage->>'late_records')::integer`.as('late'))
    .where('day', '=', sql<Date>`${day}::date`)
    .executeTakeFirstOrThrow();
  assert.equal(stored.late, 1);
});

test('maintenance and a saturated intake do not delay or skip registration', { skip }, async (t) => {
  const { socketPath, databaseUrl, beforeCleanup } = await startApiServer(t, { prefix: 'metrics-intake-' });
  const pool = new Pool({ connectionString: databaseUrl });
  beforeCleanup(() => pool.end());
  const db = kyselyOn(pool);
  const guestId = randomUUID();
  const report = (body: unknown) => postJson(socketPath, '/api/metrics/conversion', Done, body);
  const {
    body: { roomId }
  } = await postJson(socketPath, '/api/rooms', RoomCreated, {});
  await report({ kind: 'link_open', guestId, roomId });

  const gate = await pool.connect();
  const burst: ReturnType<typeof report>[] = [];
  try {
    await gate.query('BEGIN');
    await lockXact(kyselyOn(gate), lockKeys.metricsHistory);
    await gate.query('LOCK TABLE metrics_guest_intake_days IN ACCESS EXCLUSIVE MODE');
    burst.push(...Array.from({ length: 16 }, () => report({ kind: 'sighting', guestId: randomUUID() })));
    let waiting = 0;
    for (let i = 0; i < 50 && waiting < 3; i++) {
      const locks = await pool.query<{ n: number }>(`
        SELECT count(*)::int AS n FROM pg_locks WHERE relation = 'metrics_guest_intake_days'::regclass AND NOT granted
      `);
      waiting = locks.rows[0]?.n ?? 0;
      if (waiting < 3) await setTimeout(10);
    }
    assert.equal(waiting, 3);
    const started = performance.now();
    const converted = await postJson(socketPath, '/api/auth/register', Registered, {
      login: 'registration-during-scrub',
      password,
      guestId
    });
    assert.ok(performance.now() - started < 1200, 'registration should finish before the analytics timeout');
    assert.equal(converted.status, 201);
    assert.equal(converted.body.guestIdClaimed, true);
  } finally {
    await gate.query('ROLLBACK');
    gate.release();
    await Promise.all(burst);
  }
  // The link_open guest plus the three captures that held a slot; the rest of the burst is dropped.
  assert.ok((await db.selectFrom('metrics_guest_sightings').selectAll().execute()).length <= 4);
});

test(
  'the per-address Moscow-day budget only admits twenty new identities and a sighting alone cannot be claimed',
  { skip },
  async (t) => {
    const { pool, cleanup } = await createTestDatabase(t);
    t.after(cleanup);
    const db = kyselyOn(pool);
    const users = createUserRepository({ pool });
    const beforeMidnight = new Date('2027-01-04T20:59:00Z');
    const midnight = new Date('2027-01-04T21:00:00Z');
    const guests = Array.from({ length: 21 }, () => randomUUID());
    const admit = (id: string, input: Parameters<typeof recordConversionIntake>[2], at: Date, key = 'one-address') =>
      recordConversionIntake(db, { namespace: 'guest', person_id: id }, input, input.roomId ?? '', at, key);
    for (const id of guests) await admit(id, { kind: 'sighting' }, beforeMidnight);
    const passiveId = guests[0] ?? '';
    const rejectedId = guests.at(-1) ?? '';
    const sightingIds = async () =>
      (await db.selectFrom('metrics_guest_sightings').select('guest_id').execute()).map(({ guest_id }) => guest_id);
    assert.equal((await sightingIds()).length, 20);
    assert.ok(!(await sightingIds()).includes(rejectedId));
    assert.deepEqual(await db.selectFrom('metrics_person_milestones').selectAll().execute(), []);
    const passive = await users.createUser({
      login: 'passive',
      password,
      metricsGuestId: passiveId,
      now: +beforeMidnight + 1
    });
    assert.equal(passive.status, 'created');
    assert.equal(passive.guestIdClaimed, false);

    const link = { kind: 'link_open', roomId: 'room' } as const;
    await admit(rejectedId, link, beforeMidnight);
    assert.deepEqual(await db.selectFrom('metrics_link_opens').selectAll().execute(), []);
    await admit(passiveId, link, midnight);
    const promoted = await db
      .selectFrom('metrics_person_milestones')
      .selectAll()
      .where('person_id', '=', passiveId)
      .executeTakeFirstOrThrow();
    assert.equal(+promoted.first_seen_at, +beforeMidnight);
    assert.equal(+promoted.last_seen_at, +midnight);
    const confirmed = await users.createUser({
      login: 'confirmed',
      password,
      metricsGuestId: passiveId,
      now: +midnight + 1
    });
    assert.equal(confirmed.status, 'created');
    assert.equal(confirmed.guestIdClaimed, true);
    await admit(rejectedId, link, midnight);
    await admit(randomUUID(), link, beforeMidnight, 'other-address');
    assert.equal((await sightingIds()).length, 22);
  }
);

test('a session that closes on day 66 updates its mature conversion week', { skip }, async (t) => {
  const { pool, cleanup } = await createTestDatabase(t);
  t.after(cleanup);
  const db = kyselyOn(pool);
  const start = Date.parse('2027-01-04T10:00Z');
  const roomId = 'room';
  const person = { namespace: 'guest', person_id: randomUUID() } as const;
  const history = createMetricsHistoryService({ pool });
  let now = start + 64 * DAY_MS;
  const report = createMetricsReportService({ database: () => db, staff: { can: async () => true }, now: () => now });
  const read = async () => (await report.report('operator', { from: '2027-01-04', to: '2027-01-04' }))?.conversion[0];
  await recordConversionIntake(db, person, { kind: 'link_open', roomId }, roomId, new Date(start), 'test-address');
  await recordVoiceAttempt(db, person, roomId, new Date(start + 1));
  await history.scrubVoice(new Date(now - 90 * DAY_MS), new Date(now));
  const beforeClose = await read();
  assert.equal(beforeClose?.coverage.provisional, false);
  assert.equal(beforeClose?.frozen, false);
  assert.equal(beforeClose?.funnel.admissions, 0);

  now = start + 66 * DAY_MS;
  await db
    .insertInto('voice_sessions')
    .values(
      [person.person_id, randomUUID()].map((guest_id) => ({
        room_id: roomId,
        guest_id,
        joined_at: new Date(start + 100),
        left_at: new Date(now),
        metrics_admitted_at: new Date(start + 100),
        metrics_admission_tracked: true
      }))
    )
    .execute();
  assert.deepEqual((await read())?.funnel, { entries: 1, attempts: 1, admissions: 1, activations: 1 });
});

test(
  'the January 4 cutoff and a stay ending February 18 leave the same room’s February 15 funnel live',
  { skip },
  async (t) => {
    const { pool, cleanup } = await createTestDatabase(t);
    t.after(cleanup);
    const db = kyselyOn(pool);
    const old = randomUUID();
    const other = randomUUID();
    const cutoff = new Date('2027-01-04T10:00:00Z');
    const asOf = new Date(+cutoff + 90 * DAY_MS);
    const history = createMetricsHistoryService({ pool });
    const entered = new Date('2027-02-15T10:00:00Z');
    const open = (id: string, roomId: string, at: Date) =>
      recordConversionIntake(
        db,
        { namespace: 'guest', person_id: id },
        { kind: 'link_open', roomId },
        roomId,
        at,
        'test-address'
      );
    await open(old, 'long-room', new Date(+cutoff - 600_000));
    await open(other, 'long-room', entered);
    await db
      .insertInto('voice_sessions')
      .values({
        room_id: 'long-room',
        guest_id: old,
        joined_at: new Date(+cutoff - 500_000),
        metrics_admission_tracked: true,
        metrics_admitted_at: new Date(+cutoff - 500_000),
        left_at: new Date('2027-02-18T10:00:00Z')
      })
      .execute();
    const report = createMetricsReportService({
      database: () => db,
      staff: { can: async () => true },
      now: () => +asOf
    });
    const readFebruary = async () =>
      (await report.report('operator', { from: '2027-02-15', to: '2027-02-15' }))?.conversion[0];
    await recordVoiceAttempt(db, { namespace: 'guest', person_id: other }, 'long-room', new Date(+entered + 1));
    const joinFebruary = (guest_id: string) =>
      db
        .insertInto('voice_sessions')
        .values({
          room_id: 'long-room',
          guest_id,
          joined_at: new Date(+entered + 2),
          metrics_admission_tracked: true,
          metrics_admitted_at: new Date(+entered + 2),
          left_at: new Date(+entered + 310_000)
        })
        .execute();
    await joinFebruary(other);
    assert.deepEqual((await readFebruary())?.funnel, { entries: 1, attempts: 1, admissions: 1, activations: 0 });
    assert.equal(await history.scrubVoice(cutoff, asOf), 1);
    assert.equal(
      (await report.report('operator', { from: '2027-01-04', to: '2027-01-04' }))?.conversion[0]?.frozen,
      true
    );
    assert.equal((await readFebruary())?.frozen, false);
    await joinFebruary(randomUUID());
    assert.deepEqual((await readFebruary())?.funnel, { entries: 1, attempts: 1, admissions: 1, activations: 1 });
  }
);

test('a creator expiry leaves same-day conversion live with the creator captured on the open', { skip }, async (t) => {
  const { pool, cleanup } = await createTestDatabase(t);
  t.after(cleanup);
  const db = kyselyOn(pool);
  const creator = { namespace: 'guest' as const, person_id: randomUUID() };
  const entrant = { namespace: 'guest' as const, person_id: randomUUID() };
  const roomId = 'creator-expiring';
  const created = new Date('2026-10-26T09:00:00Z');
  const morning = +created + 90 * DAY_MS + 1;
  const opened = new Date(morning - 60_000);
  await recordRoomCreator(db, roomId, creator, created);
  await recordConversionIntake(db, entrant, { kind: 'link_open', roomId }, roomId, opened, 'creator-expiry');
  await createMetricsHistoryService({ pool }).scrubVoice(new Date(+created + 1), new Date(morning));
  assert.equal(await db.selectFrom('metrics_room_creators').select('room_id').executeTakeFirst(), undefined);

  const afternoon = morning + 3_600_000;
  await recordVoiceAttempt(db, entrant, roomId, new Date(afternoon));
  await db
    .insertInto('voice_sessions')
    .values(
      [entrant.person_id, randomUUID()].map((guest_id) => ({
        room_id: roomId,
        guest_id,
        joined_at: new Date(afternoon + 1),
        metrics_admission_tracked: true,
        metrics_admitted_at: new Date(afternoon + 1),
        left_at: new Date(afternoon + 310_000)
      }))
    )
    .execute();
  const report = createMetricsReportService({
    database: () => db,
    staff: { can: async () => true },
    now: () => afternoon + 320_000
  });
  const row = (await report.report('operator', { from: '2027-01-24', to: '2027-01-24' }))?.conversion[0];
  assert.equal(row?.frozen, false);
  assert.deepEqual(row?.funnel, { entries: 1, attempts: 1, admissions: 1, activations: 1 });
  assert.equal(row?.virality.knownCreators.guestArrivals, 1);
  assert.equal(row?.virality.knownCreators.guestJoins, 1);
  assert.equal(row?.virality.unknownCreators.guestArrivals, 0);

  await eraseGuestMetrics(db, creator.person_id);
  const erased = (await report.report('operator', { from: '2027-01-24', to: '2027-01-24' }))?.conversion[0];
  assert.equal(erased?.virality.knownCreators.guestArrivals, 0);
  assert.equal(erased?.virality.unknownCreators.guestArrivals, 1);
});

test('a confirmed stay after a funnel freeze is counted once even with two matching opens', { skip }, async (t) => {
  const { pool, cleanup } = await createTestDatabase(t);
  t.after(cleanup);
  const db = kyselyOn(pool);
  const cutoff = new Date('2027-01-04T10:00:00Z');
  const asOf = new Date(+cutoff + 90 * DAY_MS);
  const entered = new Date('2027-01-04T12:00:00Z');
  const keepRoom = 'replay-late';
  const people = [randomUUID(), randomUUID()];
  async function open(id: string, roomId: string, at: Date) {
    const person = { namespace: 'guest' as const, person_id: id };
    await recordConversionIntake(db, person, { kind: 'link_open', roomId }, roomId, at, 'late-funnel');
    await recordVoiceAttempt(db, person, roomId, new Date(+at + 1));
  }
  await open(randomUUID(), 'expiring-open', new Date(+cutoff - 600_000));
  for (const id of people) await open(id, keepRoom, entered);
  const service = createMetricsHistoryService({ pool });
  await service.scrubVoice(cutoff, asOf);
  let now = +asOf;
  const report = createMetricsReportService({ database: () => db, staff: { can: async () => true }, now: () => now });
  const read = async () => (await report.report('operator', { from: '2027-01-04', to: '2027-01-04' }))?.conversion[0];
  const before = await read();
  assert.equal(before?.frozen, true);
  assert.equal(before?.funnel.admissions, 0);
  await db
    .insertInto('voice_sessions')
    .values(
      [keepRoom, 'unrelated-room'].map((room_id) => ({
        room_id,
        guest_id: people[0],
        joined_at: new Date(+entered + 2),
        metrics_admission_tracked: true,
        metrics_admitted_at: new Date(+entered + 2),
        left_at: new Date(+entered + 310_000)
      }))
    )
    .execute();
  now += DAY_MS;
  const later = new Date(+cutoff + DAY_MS);
  assert.equal(await service.scrubVoice(later, new Date(now)), 2);
  assert.equal(await service.scrubVoice(later, new Date(now)), 0);
  const after = await read();
  assert.deepEqual(after?.funnel, before?.funnel);
  assert.equal(after?.coverage.late_records, 1);
  assert.equal(after?.coverage.sources?.voice, 'partial');
});

test('foreground links, account resolution and successful room creation use the normal API', { skip }, async (t) => {
  const { socketPath, databaseUrl, beforeCleanup } = await startApiServer(t, { prefix: 'metrics-conversion-' });
  const pool = new Pool({ connectionString: databaseUrl });
  beforeCleanup(() => pool.end());
  const db = kyselyOn(pool);
  const guestId = randomUUID();
  const creatorId = randomUUID();
  const {
    body: { roomId }
  } = await postJson(socketPath, '/api/rooms', RoomCreated, { guestId: creatorId });
  const report = (body: unknown, cookie?: string) =>
    postJson(socketPath, '/api/metrics/conversion', Done, body, cookie);

  await getJson(socketPath, `/api/rooms/${roomId}/peers`, RoomPeers);
  const opens = () => db.selectFrom('metrics_link_opens').selectAll().execute();
  assert.equal((await opens()).length, 0);
  await report({ kind: 'link_open', guestId, roomId: 'missing' });
  assert.equal((await opens()).length, 0);
  await report({ kind: 'link_open', guestId, roomId });
  await report({ kind: 'link_open', guestId, roomId });
  const retiredAttempt = await postJson(socketPath, '/api/metrics/conversion', Failure, {
    kind: 'voice_attempt',
    guestId,
    roomId
  });
  assert.equal(retiredAttempt.status, 400);
  assert.deepEqual(
    (await opens()).map((row) => [row.namespace, row.person_id, row.room_id]),
    [['guest', guestId, roomId]]
  );
  assert.equal(await db.selectFrom('metrics_voice_attempts').select('person_id').executeTakeFirst(), undefined);

  const owner = await postJson(socketPath, '/api/auth/register', Registered, { login: 'owner', password });
  const cookie = cookieFrom(owner.setCookie);
  await report({ kind: 'sighting', guestId, source: 'direct' }, cookie);
  const temp = await postJson(socketPath, '/api/rooms', RoomCreated, { guestId: creatorId }, cookie);
  assert.equal(temp.body.owned, false);
  for (let i = 0; i < 50; i++) {
    if ((await db.selectFrom('metrics_room_creators').select('room_id').execute()).length === 2) break;
    await setTimeout(10);
  }
  assert.deepEqual(
    await db.selectFrom('metrics_room_creators').select(['namespace', 'person_id']).orderBy('namespace').execute(),
    [
      { namespace: 'account', person_id: owner.body.user.id },
      { namespace: 'guest', person_id: creatorId }
    ]
  );
  assert.equal(
    (
      await db
        .selectFrom('metrics_person_milestones')
        .select('person_id')
        .where('namespace', '=', 'account')
        .executeTakeFirst()
    )?.person_id,
    owner.body.user.id
  );
  const unexpected = await postJson(socketPath, '/api/metrics/conversion', Failure, {
    kind: 'sighting',
    source: 'direct',
    url: 'https://example.test/secret'
  });
  assert.equal(unexpected.status, 400);

  for (let i = 0; i < 27; i++) {
    const response = await postJson(socketPath, '/api/metrics/conversion', i < 26 ? Done : Failure, {
      kind: 'sighting'
    });
    assert.equal(response.status, i < 26 ? 200 : 429);
  }

  const loggedIn = await postJson(socketPath, '/api/auth/login', SignedIn, { login: 'owner', password, guestId });
  assert.equal(loggedIn.status, 200);
  const readLink = () => db.selectFrom('metrics_weak_links').selectAll().executeTakeFirst();
  let link = await readLink();
  for (let i = 0; i < 50 && !link; i++) {
    await setTimeout(10);
    link = await readLink();
  }
  assert.equal(link?.guest_id, guestId);
  assert.equal(link?.account_id, owner.body.user.id);

  const converted = await postJson(socketPath, '/api/auth/register', Registered, {
    login: 'link-visitor',
    password,
    guestId
  });
  assert.equal(converted.status, 201);
  assert.equal(converted.body.guestIdClaimed, true);
  assert.equal(
    (
      await db
        .selectFrom('metrics_strong_links')
        .select('account_id')
        .where('guest_id', '=', guestId)
        .executeTakeFirst()
    )?.account_id,
    converted.body.user.id
  );
  const repeated = await postJson(socketPath, '/api/auth/register', Registered, {
    login: 'repeat-visitor',
    password,
    guestId
  });
  assert.equal(repeated.status, 201);
  assert.equal(repeated.body.guestIdClaimed, undefined);
});

test(
  'registration claims only observed guests, preserves milestones and source, and rolls back analytics failures',
  { skip },
  async (t) => {
    const { pool, cleanup } = await createTestDatabase(t);
    t.after(cleanup);
    const db = kyselyOn(pool);
    const users = createUserRepository({ pool });
    const guestId = randomUUID();
    const registeredAt = Date.parse('2027-01-20T12:00Z');
    const first = new Date(registeredAt - 29 * DAY_MS);
    await recordConversionIntake(
      db,
      { namespace: 'guest', person_id: guestId },
      { kind: 'link_open', roomId: 'room' },
      'room',
      first,
      'test-address'
    );
    await recordConversionIntake(
      db,
      { namespace: 'guest', person_id: guestId },
      { kind: 'sighting', source: 'campaign' },
      '',
      new Date(registeredAt - 31 * DAY_MS),
      'test-address'
    );
    await recordConversionIntake(
      db,
      { namespace: 'guest', person_id: guestId },
      { kind: 'sighting', source: 'invite', roomId: 'room' },
      'room',
      first,
      'test-address'
    );
    await recordConversionIntake(
      db,
      { namespace: 'guest', person_id: guestId },
      { kind: 'sighting', source: 'desktop' },
      '',
      new Date(registeredAt + DAY_MS),
      'test-address'
    );

    const old = await users.createUser({ login: 'taken', password });
    assert.equal(old.status, 'created');
    assert.equal((await users.createUser({ login: 'taken', password, metricsGuestId: guestId })).status, 'login_taken');
    assert.deepEqual(await db.selectFrom('metrics_strong_links').selectAll().execute(), []);
    await pool.query(`
      CREATE FUNCTION fail_conversion_account() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        RAISE EXCEPTION 'fixture account creation failure';
      END;
      $$;
      CREATE CONSTRAINT TRIGGER fail_conversion_account AFTER INSERT ON users
        DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
        WHEN (NEW.login = 'fails-commit') EXECUTE FUNCTION fail_conversion_account();
    `);
    await assert.rejects(
      users.createUser({ login: 'fails-commit', password, metricsGuestId: guestId, now: registeredAt }),
      /fixture account creation failure/
    );
    assert.equal(await users.getUserByLogin('fails-commit'), null);
    assert.deepEqual(await db.selectFrom('metrics_strong_links').selectAll().execute(), []);

    const claim = await users.createUser({ login: 'claimed', password, now: registeredAt, metricsGuestId: guestId });
    assert.equal(claim.status, 'created');
    assert.ok(claim.user);
    assert.equal(claim.guestIdClaimed, true);
    const id = claim.user.id;
    const inherited = await db
      .selectFrom('metrics_person_milestones')
      .selectAll()
      .where('person_id', '=', id)
      .executeTakeFirstOrThrow();
    assert.equal(inherited.first_seen_at.getTime(), registeredAt - 31 * DAY_MS);
    assert.equal(inherited.last_seen_at.getTime(), registeredAt + DAY_MS);
    assert.equal(inherited.source_through.getTime(), registeredAt + DAY_MS);
    const ownSeen = new Date(registeredAt + 60_000);
    await recordConversionIntake(
      db,
      { namespace: 'account', person_id: id },
      { kind: 'sighting' },
      '',
      ownSeen,
      'test-address'
    );
    const accountPerson = { namespace: 'account', person_id: id } as const;
    const accountEntries = [
      { kind: 'link_open', roomId: 'another-room' },
      { kind: 'sighting', source: 'invite', roomId: 'another-room' }
    ] as const;
    await Promise.all(
      accountEntries.map((input, offset) =>
        recordConversionIntake(db, accountPerson, input, input.roomId, new Date(+ownSeen - offset), 'test-address')
      )
    );
    assert.equal(
      (await db.selectFrom('metrics_link_opens').select('person_id').where('person_id', '=', id).execute()).length,
      1
    );
    assert.equal(
      (
        await db
          .selectFrom('metrics_registration_sources')
          .select('source')
          .where('account_id', '=', id)
          .executeTakeFirst()
      )?.source,
      'invite'
    );
    assert.equal(
      (
        await db
          .selectFrom('metrics_link_opens')
          .select('person_id')
          .where('namespace', '=', 'guest')
          .executeTakeFirst()
      )?.person_id,
      guestId
    );

    for (const [login, metricsGuestId] of [
      ['repeat', guestId],
      ['unseen', randomUUID()],
      ['invalid', 'bad']
    ] as const) {
      const result = await users.createUser({ login, password, metricsGuestId, now: registeredAt });
      assert.equal(result.status, 'created');
      assert.equal(result.guestIdClaimed, false);
    }
    const linkOnly = randomUUID();
    await recordConversionIntake(
      db,
      { namespace: 'guest', person_id: linkOnly },
      { kind: 'link_open', roomId: 'room' },
      'room',
      first,
      'test-address'
    );
    await pool.query('ALTER TABLE metrics_registration_sources ADD CONSTRAINT fixture_failure CHECK (false) NOT VALID');
    const fallback = await users.createUser({
      login: 'fallback',
      password,
      metricsGuestId: linkOnly,
      now: registeredAt
    });
    assert.equal(fallback.status, 'created');
    assert.equal(fallback.guestIdClaimed, false);
    assert.equal((await db.selectFrom('metrics_strong_links').selectAll().execute()).length, 1);
    await pool.query('ALTER TABLE metrics_registration_sources DROP CONSTRAINT fixture_failure');
    const next = await users.createUser({ login: 'linked', password, metricsGuestId: linkOnly, now: registeredAt });
    assert.equal(next.status, 'created');
    assert.equal(next.guestIdClaimed, true);
    assert.ok(next.user);
    const resolve = identityResolver([{ guest: linkOnly, account: next.user.id, at: registeredAt }], [], registeredAt);
    assert.equal(new Set([resolve('guest:' + linkOnly), resolve('account:' + next.user.id)]).size, 1);

    await recordWeakLink(db, guestId, id, new Date(registeredAt));
    await recordRoomCreator(db, 'room', { namespace: 'guest', person_id: guestId }, first);
    await eraseGuestMetrics(db, guestId);
    assert.equal(
      (await db.selectFrom('metrics_link_opens').select('person_id').where('person_id', '=', guestId).execute()).length,
      0
    );
    assert.equal((await db.selectFrom('metrics_weak_links').selectAll().execute()).length, 0);
    assert.equal((await db.selectFrom('metrics_room_creators').selectAll().execute()).length, 0);
    assert.equal((await db.selectFrom('metrics_strong_links').selectAll().execute()).length, 1);
    const erased = await db
      .selectFrom('metrics_person_milestones')
      .selectAll()
      .where('person_id', '=', id)
      .executeTakeFirstOrThrow();
    assert.equal(erased.first_seen_at.getTime(), registeredAt);
    assert.equal(erased.source_from.getTime(), registeredAt);
    assert.equal(erased.last_seen_at.getTime(), ownSeen.getTime());
    assert.equal(erased.source_through.getTime(), ownSeen.getTime());
    await db.deleteFrom('users').where('id', '=', id).execute();
    assert.equal(
      await db.selectFrom('metrics_link_opens').select('at').where('person_id', '=', id).executeTakeFirst(),
      undefined
    );

    await db
      .updateTable('users')
      .set({ deleted_at: new Date(registeredAt) })
      .where('id', '=', next.user.id)
      .execute();
    assert.equal((await db.selectFrom('metrics_strong_links').selectAll().execute()).length, 0);
    assert.equal(
      (await db.selectFrom('metrics_registration_sources').selectAll().where('account_id', '=', next.user.id).execute())
        .length,
      0
    );
  }
);

test('guard freezes totals and preserves them across rollback while scrubbing at 90 days', { skip }, async (t) => {
  const { pool, databaseUrl, cleanup } = await createTestDatabase(t);
  t.after(cleanup);
  const db = kyselyOn(pool);
  const users = createUserRepository({ pool });
  const guestId = randomUUID();
  const entrant = { namespace: 'guest', person_id: guestId } as const;
  const start = Date.parse('2027-01-04T10:00Z');
  const at = (offset: number) => new Date(start + offset);
  const roomId = 'room';
  await recordConversionIntake(
    db,
    entrant,
    { kind: 'sighting', source: 'invite', roomId },
    roomId,
    at(0),
    'test-address'
  );
  await recordVoiceAttempt(db, entrant, roomId, at(1));
  const stays = createVoiceSessionRepository({ pool });
  const defaults = {
    roomId,
    userId: null,
    guestName: 'guest',
    client: 'browser',
    os: '',
    browser: '',
    ip: ''
  } as const;
  await stays.recordSessions([
    {
      ...defaults,
      guestId,
      joinedAt: start + 10,
      admittedAt: start + 10,
      admissionTracked: true,
      leftAt: start + 400_000
    },
    {
      ...defaults,
      guestId: randomUUID(),
      joinedAt: start + 10,
      admittedAt: start + 10,
      admissionTracked: true,
      leftAt: start + 150_010
    },
    {
      ...defaults,
      guestId: randomUUID(),
      joinedAt: start + 150_010,
      admittedAt: start + 150_010,
      admissionTracked: true,
      leftAt: start + 300_010
    }
  ]);
  const account = await users.createUser({
    login: 'converted',
    password,
    metricsGuestId: guestId,
    now: start + 500_000
  });
  assert.equal(account.status, 'created');
  assert.equal(account.guestIdClaimed, true);
  assert.ok(account.user);
  const mark = await db
    .selectFrom('metrics_person_milestones')
    .select('first_voice_at')
    .where('person_id', '=', account.user.id)
    .executeTakeFirst();
  assert.equal(mark?.first_voice_at?.getTime(), start + 10);

  await assert.rejects(db.deleteFrom('metrics_link_opens').execute(), /Conversion history has not been materialized/);
  const history = createMetricsHistoryService({ pool });
  const readWeek = () =>
    db
      .selectFrom('metrics_conversion_weeks')
      .selectAll()
      .where('week', '=', sql<Date>`'2027-01-04'::date`)
      .executeTakeFirstOrThrow();
  await history.scrubVoice(at(-70 * DAY_MS), at(20 * DAY_MS));
  assert.equal((await readWeek()).frozen_at, null);
  const cutoff = at(DAY_MS);
  const asOf = at(91 * DAY_MS);
  await history.scrubActivity('2027-01-05', asOf);
  const frozen = await readWeek();
  assert.ok(frozen.frozen_at);
  assert.deepEqual(frozen.funnel, { entries: 1, attempts: 1, admissions: 1, activations: 1 });
  assert.deepEqual(frozen.registration, { afterActivation: 1, withoutActivation: 0 });
  assert.ok(
    frozen.sources && typeof frozen.sources === 'object' && 'invite' in frozen.sources && frozen.sources.invite === 1
  );
  assert.equal((await db.selectFrom('metrics_link_opens').selectAll().execute()).length, 0);
  assert.equal((await db.selectFrom('metrics_voice_attempts').selectAll().execute()).length, 0);
  assert.equal((await db.selectFrom('metrics_entry_sources').selectAll().execute()).length, 0);
  assert.equal((await db.selectFrom('metrics_registration_sources').selectAll().execute()).length, 0);
  await history.scrubVoice(cutoff, asOf);
  assert.equal(
    (await db.selectFrom('voice_sessions').select('room_id').where('room_id', 'is not', null).execute()).length,
    0
  );
  await runMigrations({ direction: 'down', databaseUrl });
  assert.deepEqual(await readWeek(), frozen);
  await runMigrations({ direction: 'up', databaseUrl });
  assert.deepEqual(await readWeek(), frozen);

  await recordConversionIntake(db, entrant, { kind: 'link_open', roomId }, roomId, at(300), 'test-address');
  await recordWeakLink(db, guestId, account.user.id, at(500_001));
  await recordRoomCreator(db, 'late-creator-room', entrant, at(500_002));
  const report = createMetricsReportService({ database: () => db, staff: { can: async () => true }, now: () => +asOf });
  const late = (await report.report('operator', { from: '2027-01-04', to: '2027-01-04' }))?.conversion[0];
  assert.deepEqual(late?.funnel, frozen.funnel);
  assert.equal(late?.coverage.late_records, 3);
});
