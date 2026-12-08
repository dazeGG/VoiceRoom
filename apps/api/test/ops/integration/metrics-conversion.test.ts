import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import test from 'node:test';
import { setTimeout } from 'node:timers/promises';
import { Pool } from 'pg';
import { sql } from 'kysely';
import { Registered, SignedIn } from '@voiceroom/shared/contracts/account';
import { Done, Failure } from '@voiceroom/shared/contracts/http';
import { RoomCreated, RoomPeers } from '@voiceroom/shared/contracts/rooms';
import { createUserRepository } from '../../../src/domains/account/user.repository.ts';
import {
  recordConversionIntake,
  recordRoomCreator,
  recordWeakLink
} from '../../../src/domains/admin/metrics-conversion.repository.ts';
import { identityResolver } from '../../../src/domains/admin/metrics-conversion.policy.ts';
import { eraseGuestMetrics } from '../../../src/domains/admin/metrics-history.repository.ts';
import { createMetricsHistoryService } from '../../../src/domains/admin/metrics-history.service.ts';
import { DAY_MS } from '../../../src/domains/admin/metrics-calendar.policy.ts';
import { createVoiceSessionRepository } from '../../../src/domains/rooms/voice-session.repository.ts';
import { kyselyOn } from '../../../src/platform/db/kysely.ts';
import { runMigrations } from '../../../src/lib/migrate.ts';
import { createTestDatabase } from '../../db-harness.ts';
import { cookieFrom, getJson, postJson, startApiServer } from '../../fakes/server-process.ts';

const skip = !process.env.TEST_DATABASE_URL;
const password = 'conversion-password';

test(
  'valid foreground links, attempts, account resolution and successful room creation use the normal API',
  { skip },
  async (t) => {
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
    await report({ kind: 'voice_attempt', guestId, roomId });
    assert.deepEqual(
      (await opens()).map((row) => [row.namespace, row.person_id, row.room_id]),
      [['guest', guestId, roomId]]
    );
    assert.equal(
      (await db.selectFrom('metrics_voice_attempts').select('person_id').executeTakeFirst())?.person_id,
      guestId
    );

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

    for (let i = 0; i < 26; i++) {
      const response = await postJson(socketPath, '/api/metrics/conversion', i < 25 ? Done : Failure, {
        kind: 'sighting'
      });
      assert.equal(response.status, i < 25 ? 200 : 429);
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
  }
);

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
      first
    );
    await recordConversionIntake(
      db,
      { namespace: 'guest', person_id: guestId },
      { kind: 'sighting', source: 'campaign' },
      '',
      new Date(registeredAt - 31 * DAY_MS)
    );
    await recordConversionIntake(
      db,
      { namespace: 'guest', person_id: guestId },
      { kind: 'sighting', source: 'invite', roomId: 'room' },
      'room',
      first
    );
    await recordConversionIntake(
      db,
      { namespace: 'guest', person_id: guestId },
      { kind: 'sighting', source: 'desktop' },
      '',
      new Date(registeredAt - DAY_MS)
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
      (await db.selectFrom('metrics_link_opens').select('person_id').executeTakeFirst())?.person_id,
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
      first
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
  await recordConversionIntake(db, entrant, { kind: 'sighting', source: 'invite', roomId }, roomId, at(0));
  await recordConversionIntake(db, entrant, { kind: 'voice_attempt', roomId }, roomId, at(1));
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

  await assert.rejects(
    db.transaction().execute(async (trx) => {
      await sql`SET LOCAL voiceroom.metrics_conversion_scrub = 'on'`.execute(trx);
      await trx.deleteFrom('metrics_link_opens').execute();
    }),
    /Conversion history has not been materialized/
  );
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
});
