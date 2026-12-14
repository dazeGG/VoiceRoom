import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { Pool } from 'pg';
import { AccountDetail } from '@voiceroom/shared/contracts/admin';
import { AcquisitionReport, MetricsReport, PeoplePage, PersonDetail } from '@voiceroom/shared/contracts/metrics';
import { calendarDate, DAY_MS, moscowDay, moscowWeek } from '../../../src/domains/admin/metrics-calendar.policy.ts';
import { recordConversionIntake } from '../../../src/domains/admin/metrics-conversion.repository.ts';
import { kyselyOn } from '../../../src/platform/db/kysely.ts';
import { request, registerAccount, startApiServer } from '../../fakes/server-process.ts';
import { staffCookie } from '../../staff-session.ts';

const skip = !process.env.TEST_DATABASE_URL;

test(
  'People is private, filters expired data, and commits audit records before returning details',
  { skip },
  async (t) => {
    const { socketPath, databaseUrl, beforeCleanup, logs } = await startApiServer(t, {
      prefix: 'metrics-people-',
      env: { AUTH_RATE_LIMIT: '0' }
    });
    const pool = new Pool({ connectionString: databaseUrl });
    beforeCleanup(() => pool.end());
    const db = kyselyOn(pool);
    const adminSite = await registerAccount(socketPath, 'operator');
    const modSite = await registerAccount(socketPath, 'moderator');
    await registerAccount(socketPath, 'converted');
    const admin = await db
      .updateTable('users')
      .set({ staff_role: 'admin' })
      .where('login', '=', 'operator')
      .returning('id')
      .executeTakeFirstOrThrow();
    await db.updateTable('users').set({ staff_role: 'moderator' }).where('login', '=', 'moderator').execute();
    const account = await db
      .selectFrom('users')
      .select('id')
      .where('login', '=', 'converted')
      .executeTakeFirstOrThrow();
    const adminCookie = await staffCookie(socketPath, adminSite);
    const moderator = await staffCookie(socketPath, modSite);
    assert.ok(adminCookie);
    assert.ok(moderator);

    const now = Date.now();
    const guest = randomUUID();
    const linked = randomUUID();
    const expired = randomUUID();
    const room = 'private-room-reference';
    const old = now - 91 * DAY_MS;
    for (const [id, at] of [
      [guest, now - 400_000],
      [linked, now - 600_000],
      [expired, old]
    ] as const) {
      const input = id === expired ? ({ kind: 'link_open', roomId: room } as const) : ({ kind: 'sighting' } as const);
      await recordConversionIntake(
        db,
        { namespace: 'guest', person_id: id },
        input,
        id === expired ? room : '',
        new Date(at),
        'test-address'
      );
    }
    const addStay = (id: string, name: string, at: number) =>
      db
        .insertInto('voice_sessions')
        .values({
          guest_id: id,
          guest_name: name,
          room_id: room,
          joined_at: new Date(at),
          left_at: new Date(at + 60_000),
          ip_key: 'secret-ip-key',
          location: 'private-location'
        })
        .execute();
    await addStay(guest, 'Current voice name', now - 300_000);
    await addStay(guest, 'Old name of a current guest', old - DAY_MS);
    await addStay(expired, 'Expired voice name', old);
    await db
      .insertInto('metrics_strong_links')
      .values({ guest_id: linked, account_id: account.id, at: new Date(now - 1000) })
      .execute();
    const options = (pathname: string) => ({ pathname, cookie: adminCookie });
    const guestsPath = '/api/admin/people?kind=guest';

    for (const pathname of [
      guestsPath,
      `/api/admin/people/person-${'0'.repeat(64)}`,
      '/api/admin/metrics',
      '/api/admin/metrics/acquisition'
    ]) {
      const denied = await request(socketPath, { pathname, cookie: moderator });
      assert.equal(denied.status, 403, pathname);
      if (pathname !== '/api/admin/metrics') assert.equal(denied.headers['cache-control'], 'no-store');
    }
    const aggregate = await request(socketPath, options('/api/admin/metrics'), MetricsReport);
    assert.equal(aggregate.status, 200);
    assert.equal(aggregate.body.timezone, 'Europe/Moscow');
    assert.equal(aggregate.body.quality?.length, 30);
    // A repeated request gets the same report, down to the moment it describes, not a newly built one.
    const repeated = await request(socketPath, options('/api/admin/metrics'), MetricsReport);
    assert.deepEqual(repeated.body, aggregate.body);
    const acquisition = await request(socketPath, options('/api/admin/metrics/acquisition'), AcquisitionReport);
    assert.deepEqual(acquisition.body, { ok: true, available: false });
    assert.equal((await request(socketPath, options('/api/admin/product'))).status, 200);
    const first = await request(socketPath, options(`${guestsPath}&limit=1`), PeoplePage);
    assert.equal(first.status, 200, logs.stdout + logs.stderr);
    assert.equal(first.headers['cache-control'], 'no-store');
    assert.equal(first.body.nextOffset, 1);
    const active = first.body.items[0];
    assert.ok(active);
    assert.deepEqual(Object.keys(active).sort(), ['activity', 'firstSeenWeek', 'kind', 'label', 'lastSeenDate', 'ref']);
    assert.equal(active.firstSeenWeek, calendarDate(moscowWeek(moscowDay(now - 400_000))));
    assert.equal(active.lastSeenDate, calendarDate(moscowDay(now - 240_000)));
    assert.equal(active.activity, 'within_7_days');
    assert.notEqual(active.label, guest);
    const following = await request(socketPath, options(`${guestsPath}&limit=1&offset=1`), PeoplePage);
    assert.equal(following.body.nextOffset, null);
    const linkedGuest = following.body.items[0];
    assert.ok(linkedGuest);
    assert.deepEqual(Object.keys(linkedGuest).sort(), Object.keys(active).sort());
    for (const filter of ['linked', 'voice']) {
      const rejected = await request(socketPath, options(`${guestsPath}&filter=${filter}`));
      assert.equal(rejected.status, 400, filter);
      assert.equal(rejected.body.code, 'invalid_request');
      assert.equal(rejected.headers['cache-control'], 'no-store');
      assert.equal('items' in rejected.body, false);
    }
    assert.equal((await db.selectFrom('admin_actions').select('id').execute()).length, 0);
    const linkedDetail = await request(socketPath, options(`/api/admin/people/${linkedGuest.ref}`), PersonDetail);
    const linkedRef = linkedDetail.body.person.accountRef;
    assert.ok(linkedRef && linkedRef !== account.id);
    const card = await request(socketPath, options(`/api/admin/accounts/${linkedRef}`), AccountDetail);
    assert.equal(card.body.account.login, 'converted');
    assert.equal(card.headers['cache-control'], 'no-store');
    const deniedCard = await request(socketPath, { pathname: `/api/admin/accounts/${linkedRef}`, cookie: moderator });
    assert.equal(deniedCard.status, 404);
    assert.equal('account' in deniedCard.body, false);
    const accounts = await request(socketPath, options('/api/admin/people?kind=account'), PeoplePage);
    const operator = accounts.body.items.find(({ label }) => label === 'operator');
    assert.ok(operator);
    assert.deepEqual(Object.keys(operator).sort(), Object.keys(active).sort());

    const failedRange = await request(socketPath, options(`${guestsPath}&from=2020-01-01`));
    assert.equal(failedRange.status, 400);
    assert.equal(failedRange.headers['cache-control'], 'no-store');
    const oldDay = calendarDate(moscowDay(old));
    const oldList = await request(socketPath, options(`${guestsPath}&from=${oldDay}&to=${oldDay}`), PeoplePage);
    assert.equal(oldList.body.items[0]?.activity, 'older');
    const expiredRef = oldList.body.items[0]?.ref;
    assert.ok(expiredRef);
    const individual = (ref: string) => options(`/api/admin/people/${ref}`);
    const stale = await request(socketPath, individual(expiredRef), PersonDetail);
    assert.equal(stale.body.person.expired, true);
    assert.equal(stale.body.person.voiceName, null);
    assert.equal(stale.body.actions.voice, 0);
    assert.deepEqual(stale.body.rooms, []);
    const detail = await request(socketPath, individual(active.ref), PersonDetail);
    assert.equal(detail.body.person.voiceName, 'Current voice name');
    assert.equal(detail.headers['cache-control'], 'no-store');
    assert.equal(detail.body.actions.voice, 1, 'cleanup has not run, but the old stay is outside the cutoff');
    assert.equal(detail.body.rooms.length, 1);
    const accountDetail = await request(socketPath, individual(operator.ref), PersonDetail);
    assert.equal(accountDetail.body.person.kind, 'account');
    const leaked = JSON.stringify([
      first.body,
      accounts.body,
      following.body,
      detail.body,
      stale.body,
      accountDetail.body
    ]);
    for (const secret of [
      room,
      guest,
      expired,
      linked,
      account.id,
      admin.id,
      'secret-ip-key',
      'private-location',
      'Old name of a current guest',
      'Expired voice name'
    ])
      assert.ok(!leaked.includes(secret), secret);
    const audits = () =>
      db
        .selectFrom('admin_actions')
        .select(['admin_user_id', 'target_user_id', 'target_person_ref'])
        .where('action', '=', 'person_detail_read')
        .orderBy('created_at')
        .execute();
    assert.deepEqual(
      await audits(),
      [linkedGuest.ref, linkedRef, expiredRef, active.ref, operator.ref].map((ref) => ({
        admin_user_id: admin.id,
        target_user_id: null,
        target_person_ref: ref
      }))
    );
    await request(socketPath, individual(`person-${'0'.repeat(64)}`));
    assert.equal((await audits()).length, 5, 'missing records are not logged as reads');
    await pool.query(`
    CREATE FUNCTION fail_people_audit() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE EXCEPTION 'fixture audit failure'; END; $$;
    CREATE CONSTRAINT TRIGGER fail_people_audit AFTER INSERT ON admin_actions
      DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
      WHEN (NEW.action = 'person_detail_read') EXECUTE FUNCTION fail_people_audit();
  `);
    const failed = await request(socketPath, individual(active.ref));
    assert.equal(failed.status, 500);
    assert.equal(failed.headers['cache-control'], 'no-store');
    assert.equal('person' in failed.body, false);
    const failedCard = await request(socketPath, options(`/api/admin/accounts/${linkedRef}`));
    assert.equal(failedCard.status, 500);
    assert.equal(failedCard.headers['cache-control'], 'no-store');
    assert.equal('account' in failedCard.body, false);
    assert.equal((await audits()).length, 5);
  }
);
