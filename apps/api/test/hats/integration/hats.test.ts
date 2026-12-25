// New Year hats through the real app: HTTP for choosing, WebSocket for voice
// seats, the database for stays. The clock is the process clock (Date), moved
// with the test runner's mock so the season, 1 January and ten hours can be reached.

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test, { mock, type TestContext } from 'node:test';
import { Me, SignedIn } from '@voiceroom/shared/contracts/account';
import { HAT_IDS, HatsUpdatedEvent, MyHatsResponse, type HatId, type MyHats } from '@voiceroom/shared/contracts/hats';
import { RedeemPromoResponse } from '@voiceroom/shared/contracts/promo';
import { FriendList } from '@voiceroom/shared/contracts/social';
import { MemberPage } from '@voiceroom/shared/contracts/membership';
import { createApiRuntime } from '../../../src/app/api-runtime.ts';
import { createPromoCode } from '../../../src/domains/hats/promo.repository.ts';
import { kyselyOn } from '../../../src/platform/db/kysely.ts';
import type { Timer } from '../../../src/platform/types.ts';
import { createTestDatabase } from '../../db-harness.ts';
import { checked } from '../../helpers/checked.ts';
import { cookieFrom } from '../../fakes/server-process.ts';
import { joinVoiceRoom, openWs, sendWs, waitForClose, waitForWsType, type WsSession } from '../../ws-harness.ts';

const skip = !process.env.TEST_DATABASE_URL;
const ROOM = 'hats-room';
const DEC_20 = Date.parse('2026-12-20T12:00:00Z');
const FEB_1 = Date.parse('2027-02-01T12:00:00Z');
// Out of the season, yet inside the 30 days a session registered on 20 December lasts.
const JAN_15 = Date.parse('2027-01-15T12:00:00Z');

function realtimeClock(at: number) {
  let nextId = 0;
  const pending = new Map<Timer, { due: number; callback: () => void }>();
  return {
    options: {
      realtimeNow: () => at,
      realtimeSetTimeout(callback: () => void, delay: number) {
        const id = ++nextId;
        pending.set(id, { due: at + delay, callback });
        return id;
      },
      realtimeClearTimeout(timer: Timer) {
        pending.delete(timer);
      }
    },
    advanceTo(time: number) {
      at = time;
      mock.timers.setTime(time);
      for (const [id, { due, callback }] of pending) {
        if (due <= at && pending.delete(id)) callback();
      }
    }
  };
}

async function start(t: TestContext, now: number, clock?: ReturnType<typeof realtimeClock>) {
  const database = await createTestDatabase(t);
  const runtime = createApiRuntime({
    env: { NODE_ENV: 'test', AUTH_RATE_LIMIT: '0', ROOM_CREATE_POW_DIFFICULTY: '0', MAX_ROOM_PEERS: '8' }
  });
  runtime.services.connect({ databaseUrl: database.databaseUrl });
  const app = runtime.createApp(clock?.options);
  const sockets = new Set<WsSession['ws']>();
  t.after(async () => {
    mock.timers.reset();
    for (const socket of sockets) socket.terminate();
    await app.close();
    await runtime.closeStores();
    await database.cleanup();
  });
  await app.listen({ port: 0, host: '127.0.0.1' });
  const address = app.server.address();
  assert.ok(address && typeof address !== 'string');
  const port = address.port;
  mock.timers.enable({ apis: ['Date'], now });

  async function register(login: string) {
    const response = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { login, displayName: login, password: 'password123', passwordConfirm: 'password123' }
    });
    assert.equal(response.statusCode, 201, response.body);
    const { user } = checked(SignedIn, response.json<unknown>());
    return { id: user.id, cookie: cookieFrom(response.headers['set-cookie']) };
  }
  type Account = Awaited<ReturnType<typeof register>>;

  const hatsOf = async (account: Account): Promise<MyHats> => {
    const response = await app.inject({ method: 'GET', url: '/api/hats', headers: { cookie: account.cookie } });
    assert.equal(response.statusCode, 200, response.body);
    return checked(MyHatsResponse, response.json<unknown>()).hats;
  };
  const put = (account: Account, what: 'worn' | 'heart', hat: HatId | null) =>
    app.inject({ method: 'PUT', url: `/api/hats/${what}`, headers: { cookie: account.cookie }, payload: { hat } });
  const claim = (account: Account, hat: HatId) =>
    app.inject({ method: 'POST', url: '/api/hats/claim', headers: { cookie: account.cookie }, payload: { hat } });
  const me = async (account: Account) => {
    const response = await app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie: account.cookie } });
    const { user } = checked(Me, response.json<unknown>());
    assert.ok(user);
    return user;
  };

  await database.pool.query(`INSERT INTO rooms(id, kind, is_static) VALUES ($1, 'main', true)`, [ROOM]);

  let peerCount = 0;
  async function connect(account: Account | null) {
    const session = openWs(port, account ? { cookie: account.cookie } : {});
    sockets.add(session.ws);
    await session.ready;
    return session;
  }
  async function seat(account: Account | null, extra: { timeZone?: string } = {}) {
    peerCount += 1;
    const session = await connect(account);
    const target = { roomId: ROOM, peerId: `hat-peer-${peerCount}`, sessionToken: String(peerCount).padStart(32, 's') };
    await joinVoiceRoom(session, { ...target, name: account ? 'Account' : 'Guest', ...extra });
    return { session, target };
  }
  const leave = (joined: Awaited<ReturnType<typeof seat>>) => {
    sendWs(joined.session.ws, 'room.leave', joined.target);
  };
  async function until<T>(check: () => Promise<T | false | undefined>, what: string): Promise<T> {
    const started = performance.now();
    for (;;) {
      const found = await check();
      if (found) return found;
      assert.ok(performance.now() - started < 5000, `Timed out waiting for ${what}`);
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  }
  const earned = (account: Account, hat: HatId) =>
    until(async () => ((await hatsOf(account)).earned.includes(hat) ? true : undefined), `${hat} to be earned`);

  return { app, register, hatsOf, put, claim, me, connect, seat, leave, until, earned, port, pool: database.pool };
}

test(
  'a free hat can be chosen, an unearned one is refused, and the choice is shown to the account',
  { skip },
  async (t) => {
    const { register, hatsOf, put, me } = await start(t, DEC_20);
    const ann = await register('ann');

    assert.deepEqual(await hatsOf(ann), {
      season: true,
      worn: null,
      heart: null,
      promoHidden: false,
      earned: [],
      progress: { antlersMinutes: 0, antlersGoalMinutes: 600 }
    });
    const chosen = await put(ann, 'worn', 'knit');
    assert.equal(chosen.statusCode, 200, chosen.body);
    assert.equal((await hatsOf(ann)).worn, 'knit');
    assert.equal((await me(ann)).hat, 'knit');

    for (const hat of ['party', 'antlers', 'midnight'] as const) {
      const refused = await put(ann, 'worn', hat);
      assert.equal(refused.statusCode, 403);
      assert.partialDeepStrictEqual(refused.json(), { ok: false, code: 'hat_not_available' });
      assert.equal((await put(ann, 'heart', hat)).statusCode, 403, 'the heart needs a hat that can be worn');
    }
    assert.equal((await hatsOf(ann)).worn, 'knit');

    assert.equal((await put(ann, 'worn', null)).statusCode, 200);
    assert.equal((await me(ann)).hat, null);
    assert.equal((await put(ann, 'worn', 'santa')).statusCode, 200);
    assert.equal((await put(ann, 'heart', 'santa')).statusCode, 200);
    assert.equal((await hatsOf(ann)).heart, 'santa');
  }
);

test('the sidebar card stays hidden once dismissed or answered by choosing a hat', { skip }, async (t) => {
  const { register, hatsOf, put, app } = await start(t, DEC_20);
  const dismissed = await register('dismissed');
  const chose = await register('chose');
  const untouched = await register('untouched');

  const hide = await app.inject({
    method: 'POST',
    url: '/api/hats/promo-hidden',
    headers: { cookie: dismissed.cookie }
  });
  assert.equal(hide.statusCode, 200, hide.body);
  assert.equal(checked(MyHatsResponse, hide.json<unknown>()).hats.promoHidden, true);
  assert.equal(
    (await app.inject({ method: 'POST', url: '/api/hats/promo-hidden', headers: { cookie: dismissed.cookie } }))
      .statusCode,
    200
  );
  assert.equal((await hatsOf(dismissed)).promoHidden, true);

  assert.equal((await hatsOf(chose)).promoHidden, false);
  assert.equal((await put(chose, 'worn', 'santa')).statusCode, 200);
  assert.equal((await put(chose, 'worn', null)).statusCode, 200);
  assert.equal((await hatsOf(chose)).promoHidden, true, 'a later take-off does not bring the card back');

  assert.equal((await hatsOf(untouched)).promoHidden, false);
  assert.equal((await app.inject({ method: 'POST', url: '/api/hats/promo-hidden' })).statusCode, 401);
});

test('the hat routes need a signed-in account', { skip }, async (t) => {
  const { app } = await start(t, DEC_20);
  assert.equal((await app.inject({ method: 'GET', url: '/api/hats' })).statusCode, 401);
  assert.equal((await app.inject({ method: 'PUT', url: '/api/hats/worn', payload: { hat: 'santa' } })).statusCode, 401);
});

test(
  'a promo code permanently grants the catalogue without quest progress or an active season',
  { skip },
  async (t) => {
    const { app, register, hatsOf, put, pool } = await start(t, JAN_15);
    const ann = await register('ann');
    const promo = 'winter-fixture';
    const id = await createPromoCode(kyselyOn(pool), {
      code: promo,
      reward: 'all_hats',
      maxRedemptions: 1,
      expiresAt: null
    });
    assert.ok(id);
    const stored = await pool.query<{ code_hash: string }>('SELECT code_hash FROM promo_codes WHERE id = $1', [id]);
    assert.equal(stored.rows[0]?.code_hash, crypto.createHash('sha256').update(promo).digest('hex'));

    const redeem = (code: string) =>
      app.inject({
        method: 'POST',
        url: '/api/promo/redeem',
        headers: { cookie: ann.cookie },
        payload: { code }
      });
    const first = await redeem('  WINTER-Fixture ');
    assert.equal(first.statusCode, 200, first.body);
    const result = checked(RedeemPromoResponse, first.json<unknown>());
    assert.equal(result.reward, 'all_hats');
    assert.equal(result.hats.season, false);
    assert.deepEqual(result.hats.earned.toSorted(), [...HAT_IDS].sort());
    assert.equal(result.hats.progress.antlersMinutes, 600);
    assert.deepEqual(await hatsOf(ann), result.hats);
    assert.equal((await put(ann, 'heart', 'antlers')).statusCode, 200);

    const second = await redeem(promo);
    assert.equal(second.statusCode, 409);
    assert.partialDeepStrictEqual(second.json(), { code: 'promo_code_already_used' });

    mock.timers.setTime(DEC_20 + 365 * 24 * 60 * 60 * 1000);
    const signedBackIn = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { login: 'ann', password: 'password123' }
    });
    assert.equal(signedBackIn.statusCode, 200, signedBackIn.body);
    const laterAnn = { id: ann.id, cookie: cookieFrom(signedBackIn.headers['set-cookie']) };
    // The event is over for good, yet every granted hat can still be the one on the profile.
    for (const hat of HAT_IDS) assert.equal((await put(laterAnn, 'heart', hat)).statusCode, 200);
  }
);

test('guests cannot redeem and unavailable codes return the same not-found error', { skip }, async (t) => {
  const { app, register, pool, hatsOf } = await start(t, DEC_20);
  const ann = await register('ann');
  const db = kyselyOn(pool);
  const disabled = await createPromoCode(db, {
    code: 'fixture-disabled',
    reward: 'all_hats',
    maxRedemptions: null,
    expiresAt: null
  });
  await db
    .updateTable('promo_codes')
    .set({ disabled: true })
    .where('id', '=', disabled ?? '')
    .execute();
  await createPromoCode(db, {
    code: 'fixture-expired',
    reward: 'all_hats',
    maxRedemptions: null,
    expiresAt: new Date(DEC_20)
  });
  await createPromoCode(db, { code: 'fixture-available', reward: 'all_hats', maxRedemptions: null, expiresAt: null });
  const guest = await app.inject({ method: 'POST', url: '/api/promo/redeem', payload: { code: 'fixture-available' } });
  assert.equal(guest.statusCode, 401);
  for (const code of ['fixture-unknown', 'fixture-disabled', 'fixture-expired']) {
    const response = await app.inject({
      method: 'POST',
      url: '/api/promo/redeem',
      headers: { cookie: ann.cookie },
      payload: { code }
    });
    assert.equal(response.statusCode, 404, response.body);
    assert.partialDeepStrictEqual(response.json(), { code: 'promo_code_not_found' });
  }
  assert.deepEqual((await hatsOf(ann)).earned, []);
});

test('concurrent redeemers cannot exceed the maximum and a deletion does not refill it', { skip }, async (t) => {
  const { app, register, pool, hatsOf } = await start(t, DEC_20);
  const ann = await register('ann');
  const bob = await register('bob');
  const code = 'fixture-capped';
  await createPromoCode(kyselyOn(pool), { code, reward: 'all_hats', maxRedemptions: 1, expiresAt: null });
  const redeem = (cookie: string) =>
    app.inject({ method: 'POST', url: '/api/promo/redeem', headers: { cookie }, payload: { code } });
  const [first, second] = await Promise.all([redeem(ann.cookie), redeem(bob.cookie)]);
  assert.deepEqual([first.statusCode, second.statusCode].sort(), [200, 404]);
  const [winner, loser] = first.statusCode === 200 ? [ann, bob] : [bob, ann];
  assert.deepEqual((await hatsOf(loser)).earned, []);
  await pool.query('DELETE FROM users WHERE id = $1', [winner.id]);
  const refused = await redeem(loser.cookie);
  assert.equal(refused.statusCode, 404);
  assert.partialDeepStrictEqual(refused.json(), { code: 'promo_code_not_found' });
});

test('promo guesses are limited by both account and source IP', { skip }, async (t) => {
  const { app, register } = await start(t, DEC_20);
  const guess = (cookie: string, remoteAddress: string) =>
    app.inject({
      method: 'POST',
      url: '/api/promo/redeem',
      headers: { cookie },
      remoteAddress,
      payload: { code: 'fixture-guess' }
    });
  const ann = await register('ann');
  for (let i = 1; i <= 5; i++) assert.equal((await guess(ann.cookie, `192.0.2.${i}`)).statusCode, 404);
  const accountLimited = await guess(ann.cookie, '192.0.2.6');
  assert.equal(accountLimited.statusCode, 429);
  assert.partialDeepStrictEqual(accountLimited.json(), { code: 'rate_limited' });
  assert.equal(accountLimited.headers['retry-after'], '60');

  const ip = '192.0.2.100';
  for (const login of ['brad', 'cara', 'dave', 'erin']) {
    const account = await register(login);
    for (let i = 0; i < 5; i++) assert.equal((await guess(account.cookie, ip)).statusCode, 404);
  }
  const frank = await register('frank');
  assert.equal((await guess(frank.cookie, ip)).statusCode, 429);
  assert.equal((await guess(frank.cookie, '192.0.2.101')).statusCode, 404);
});

test('the party hat needs three people in the call: two do not earn it, a third guest does', { skip }, async (t) => {
  const { register, hatsOf, put, seat, earned } = await start(t, DEC_20);
  const ann = await register('ann');
  const bob = await register('bob');

  const annSeat = await seat(ann);
  const bobSeat = await seat(bob);
  const annEvents = annSeat.session.frames.length;
  assert.deepEqual((await hatsOf(ann)).earned, [], 'two people are not a party');
  assert.deepEqual((await hatsOf(bob)).earned, []);
  assert.equal((await put(ann, 'worn', 'party')).statusCode, 403);

  await seat(null);
  await earned(ann, 'party');
  await earned(bob, 'party');
  const event = await waitForWsType(annSeat.session.frames, 'account.hats.updated', undefined, 5000, annEvents);
  assert.equal(checked(HatsUpdatedEvent, event.payload).hats.earned.includes('party'), true);

  // Earning is idempotent: another person joining changes nothing.
  await seat(null);
  assert.deepEqual((await hatsOf(ann)).earned, ['party']);

  // Wearing it shows on the seat of everyone in the room.
  const bobFrames = bobSeat.session.frames.length;
  assert.equal((await put(ann, 'worn', 'party')).statusCode, 200);
  const updated = await waitForWsType(
    bobSeat.session.frames,
    'room.peer.updated',
    (frame) => frame.payload.peer.accountUserId === ann.id && frame.payload.peer.hat === 'party',
    5000,
    bobFrames
  );
  assert.equal(updated.payload.peer.hat, 'party');
});

test(
  'the midnight hat is earned by joining voice on 1 January before 08:00 where the client is',
  { skip },
  async (t) => {
    const { register, hatsOf, seat, earned } = await start(t, Date.parse('2027-01-01T06:59:59Z'));
    const early = await register('early');
    const late = await register('late');
    const bogus = await register('bogus');
    const moscow = await register('moscow');

    // 07:59:59 in Berlin.
    await seat(early, { timeZone: 'Europe/Berlin' });
    await earned(early, 'midnight');

    // 08:00:00 in Berlin is too late.
    mock.timers.setTime(Date.parse('2027-01-01T07:00:00Z'));
    await seat(late, { timeZone: 'Europe/Berlin' });
    await new Promise((resolve) => setTimeout(resolve, 150));
    assert.equal((await hatsOf(late)).earned.includes('midnight'), false);

    // An invalid zone is Moscow: 07:30 there at 04:30Z, 08:30 at 05:30Z.
    mock.timers.setTime(Date.parse('2027-01-01T05:30:00Z'));
    await seat(bogus, { timeZone: 'Not/AZone' });
    await new Promise((resolve) => setTimeout(resolve, 150));
    assert.equal((await hatsOf(bogus)).earned.includes('midnight'), false);
    mock.timers.setTime(Date.parse('2027-01-01T04:30:00Z'));
    await seat(moscow);
    await earned(moscow, 'midnight');
  }
);

test(
  'existing voice seats earn the midnight hat in their own zones, including after a reconnect',
  { skip },
  async (t) => {
    const before = Date.parse('2026-12-31T20:59:50Z');
    const clock = realtimeClock(before);
    const { register, hatsOf, connect, seat, leave, until } = await start(t, before, clock);
    const moscow = await register('moscow');
    const berlin = await register('berlin');
    const departed = await register('departed');
    const moscowSeat = await seat(moscow);
    const berlinSeat = await seat(berlin, { timeZone: 'Europe/Berlin' });
    const departedSeat = await seat(departed);
    const guest = await seat(null);
    const updates = (session: WsSession) =>
      session.frames.filter(
        (frame) =>
          frame.type === 'account.hats.updated' &&
          checked(HatsUpdatedEvent, frame.payload).hats.earned.includes('midnight')
      );
    for (const { session } of [moscowSeat, berlinSeat, departedSeat]) {
      await until(
        async () =>
          session.frames.find(
            (frame) =>
              frame.type === 'account.hats.updated' &&
              checked(HatsUpdatedEvent, frame.payload).hats.earned.includes('party')
          ),
        'the party update before midnight'
      );
    }

    leave(departedSeat);
    await until(
      async () =>
        moscowSeat.session.frames.find(
          (frame) => frame.type === 'room.peer.left' && frame.payload.peerId === departedSeat.target.peerId
        ),
      'departed peer to leave'
    );

    const closed = waitForClose(berlinSeat.session.ws);
    berlinSeat.session.ws.terminate();
    await closed;
    const reconnected = await connect(berlin);
    // The replacement transport keeps its seat's Berlin zone even without a new zone in the payload.
    await joinVoiceRoom(reconnected, { ...berlinSeat.target, name: 'Berlin' });
    assert.equal((await hatsOf(moscow)).earned.includes('midnight'), false);

    clock.advanceTo(Date.parse('2026-12-31T21:00:00Z'));
    await until(async () => updates(moscowSeat.session)[0], 'the Moscow midnight update');
    assert.equal((await hatsOf(berlin)).earned.includes('midnight'), false);
    assert.equal((await hatsOf(departed)).earned.includes('midnight'), false);

    clock.advanceTo(Date.parse('2026-12-31T23:00:00Z'));
    await until(async () => updates(reconnected)[0], 'the Berlin midnight update');
    clock.advanceTo(Date.parse('2026-12-31T23:01:00Z'));
    assert.equal((await hatsOf(berlin)).earned.includes('midnight'), true);
    assert.equal(updates(reconnected).length, 1);
    assert.equal(updates(moscowSeat.session).length, 1);
    assert.equal(updates(guest.session).length, 0);
    assert.equal(
      guest.session.frames.some((frame) => frame.type === 'error'),
      false
    );
  }
);

test(
  'ten hours of voice since 15 December earn the antlers, nine hours and fifty-nine minutes do not',
  { skip },
  async (t) => {
    const { register, hatsOf, seat, leave, earned, until } = await start(t, DEC_20);
    const long = await register('long');
    const short = await register('short');

    const longSeat = await seat(long);
    const shortSeat = await seat(short);
    mock.timers.tick(599 * 60_000);
    leave(shortSeat);
    await until(async () => ((await hatsOf(short)).progress.antlersMinutes === 599 ? true : undefined), '599 minutes');
    assert.deepEqual((await hatsOf(short)).earned, []);

    mock.timers.tick(60_000);
    leave(longSeat);
    await earned(long, 'antlers');
    assert.equal((await hatsOf(long)).progress.antlersMinutes, 600);
  }
);

test(
  'after the season the hats come off, only the heart hat is exposed, and only the heart may change',
  { skip },
  async (t) => {
    const { app, port, register, hatsOf, put, me, seat } = await start(t, DEC_20);
    const ann = await register('ann');
    const bob = await register('bob');
    assert.equal((await put(ann, 'worn', 'santa')).statusCode, 200);
    assert.equal((await put(ann, 'heart', 'knit')).statusCode, 200);

    // Friends see the hat in the season, and a friend.updated when it changes.
    const befriend = await app.inject({
      method: 'POST',
      url: '/api/friends/requests',
      headers: { cookie: bob.cookie },
      payload: { login: 'ann' }
    });
    assert.ok(befriend.statusCode === 200 || befriend.statusCode === 201, befriend.body);
    const incoming = await app.inject({ method: 'GET', url: '/api/friends/requests', headers: { cookie: ann.cookie } });
    const requestId = incoming.json<{ incoming: { id: string }[] }>().incoming[0]?.id;
    assert.ok(requestId);
    const accepted = await app.inject({
      method: 'POST',
      url: `/api/friends/requests/${encodeURIComponent(requestId)}/accept`,
      headers: { cookie: ann.cookie },
      payload: {}
    });
    assert.equal(accepted.statusCode, 200);
    const friendHat = async () => {
      const list = await app.inject({ method: 'GET', url: '/api/friends', headers: { cookie: bob.cookie } });
      const friend = checked(FriendList, list.json<unknown>()).friends.find((entry) => entry.user.id === ann.id);
      return { hat: friend?.user.hat, heartHat: friend?.user.heartHat };
    };
    assert.deepEqual(await friendHat(), { hat: 'santa', heartHat: 'knit' });

    const watcher = openWs(port, { cookie: bob.cookie });
    await watcher.ready;
    t.after(() => watcher.ws.close());
    const before = watcher.frames.length;
    assert.equal((await put(ann, 'worn', 'knit')).statusCode, 200);
    const friendUpdated = await waitForWsType(watcher.frames, 'friend.updated', undefined, 5000, before);
    assert.equal(friendUpdated.payload.user.hat, 'knit');
    assert.equal(friendUpdated.payload.user.heartHat, 'knit');
    assert.equal((await put(ann, 'worn', 'santa')).statusCode, 200);

    await seat(ann);
    const bobSeat = await seat(bob);
    const peerHats = () =>
      bobSeat.session.frames.flatMap((frame) =>
        frame.type === 'room.snapshot' ? frame.payload.peers.map((peer) => [peer.accountUserId, peer.hat]) : []
      );
    assert.deepEqual(
      peerHats().find(([id]) => id === ann.id),
      [ann.id, 'santa']
    );

    mock.timers.setTime(JAN_15);
    assert.deepEqual(await friendHat(), { hat: null, heartHat: 'knit' });
    const own = await me(ann);
    assert.ok(own);
    assert.equal(own.hat, null);
    assert.equal(own.heartHat, 'knit');
    const stored = await hatsOf(ann);
    assert.equal(stored.season, false);
    assert.equal(stored.worn, 'santa', 'the choice itself is kept');

    const closed = await put(ann, 'worn', 'knit');
    assert.equal(closed.statusCode, 409);
    assert.partialDeepStrictEqual(closed.json(), {
      ok: false,
      code: 'hat_season_closed',
      error: 'Праздничные шапки сейчас недоступны'
    });
    assert.equal((await put(ann, 'worn', null)).statusCode, 200, 'a hat can always be taken off');
    assert.equal((await put(ann, 'heart', 'santa')).statusCode, 200, 'the heart is not a season matter');
    assert.equal((await friendHat()).heartHat, 'santa');

    // A seat taken after the season carries no hat,.
    const lateSeat = await seat(bob);
    const lateSnapshot = lateSeat.session.frames.find((frame) => frame.type === 'room.snapshot');
    assert.ok(lateSnapshot && lateSnapshot.type === 'room.snapshot');
    assert.deepEqual(
      lateSnapshot.payload.peers.filter((peer) => peer.hat),
      []
    );
  }
);

test(
  'a registered guest gets the hat they tried on if it is free, else Red, and Party only in a call of three',
  { skip },
  async (t) => {
    const { register, hatsOf, claim, seat, earned } = await start(t, DEC_20);
    const free = await register('free');
    const unearned = await register('unearned');
    const crowded = await register('crowded');
    const twice = await register('twice');

    assert.equal((await claim(free, 'knit')).statusCode, 200);
    assert.equal((await hatsOf(free)).worn, 'knit');

    assert.equal((await claim(unearned, 'antlers')).statusCode, 200);
    const fallback = await hatsOf(unearned);
    assert.equal(fallback.worn, 'santa');
    assert.deepEqual(fallback.earned, []);

    // Alone, or with one other person, Party falls back to Red.
    const alone = await register('alone');
    assert.equal((await claim(alone, 'party')).statusCode, 200);
    assert.equal((await hatsOf(alone)).worn, 'santa');

    // In a call of three Party is earned on the spot, before the join rule needed to run.
    await seat(null);
    await seat(null);
    await seat(crowded);
    assert.equal((await claim(crowded, 'party')).statusCode, 200);
    const party = await hatsOf(crowded);
    assert.equal(party.worn, 'party');
    await earned(crowded, 'party');

    // The claim is for a first hat only: it never replaces a choice already made.
    assert.equal((await claim(twice, 'knit')).statusCode, 200);
    assert.equal((await claim(twice, 'santa')).statusCode, 200);
    assert.equal((await hatsOf(twice)).worn, 'knit');
  }
);

test('a claim outside the season stores nothing', { skip }, async (t) => {
  const { register, hatsOf, claim } = await start(t, FEB_1);
  const ann = await register('ann');
  assert.equal((await claim(ann, 'santa')).statusCode, 200);
  assert.equal((await hatsOf(ann)).worn, null);
});

test('room members carry the hat and the heart hat of the account', { skip }, async (t) => {
  const { app, register, put, pool } = await start(t, DEC_20);
  const ann = await register('ann');
  await pool.query(`INSERT INTO rooms(id, kind, is_static, owner_id) VALUES ('hats-members', 'main', true, $1)`, [
    ann.id
  ]);
  await pool.query(
    `INSERT INTO room_memberships(id, room_id, user_id, role) VALUES ($1, 'hats-members', $2, 'owner')`,
    [crypto.randomUUID(), ann.id]
  );
  assert.equal((await put(ann, 'worn', 'santa')).statusCode, 200);
  assert.equal((await put(ann, 'heart', 'knit')).statusCode, 200);
  const response = await app.inject({
    method: 'GET',
    url: '/api/rooms/hats-members/members',
    headers: { cookie: ann.cookie }
  });
  assert.equal(response.statusCode, 200, response.body);
  const member = checked(MemberPage, response.json<unknown>()).members.find((entry) => entry.userId === ann.id);
  assert.equal(member?.hat, 'santa');
  assert.equal(member?.heartHat, 'knit');
});

test(
  'a guest who registers during the night gets the midnight hat only while in voice where it is earned',
  { skip },
  async (t) => {
    const { register, claim, seat, until, hatsOf } = await start(t, DEC_20);
    const inside = await register('inside');
    const elsewhere = await register('elsewhere');
    const outside = await register('outside');
    // 03:00 in Moscow on 1 January, 16:00 on 31 December in Los Angeles.
    const night = Date.parse('2027-01-01T00:00:00Z');

    // Seated before midnight, so that the join itself grants nothing.
    mock.timers.setTime(Date.parse('2026-12-31T12:00:00Z'));
    await seat(inside, { timeZone: 'Europe/Moscow' });
    await seat(elsewhere, { timeZone: 'America/Los_Angeles' });
    await until(async () => (await hatsOf(elsewhere)).season, 'the season');
    mock.timers.setTime(night);

    for (const [account, worn] of [
      [inside, 'midnight'],
      [elsewhere, 'santa'],
      [outside, 'santa']
    ] as const) {
      const response = await claim(account, 'midnight');
      assert.equal(response.statusCode, 200, response.body);
      const { hats } = checked(MyHatsResponse, response.json<unknown>());
      assert.equal(hats.worn, worn);
      assert.equal(hats.earned.includes('midnight'), worn === 'midnight');
    }
  }
);
