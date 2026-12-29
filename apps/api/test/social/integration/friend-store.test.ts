import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';

import { createFriendStore } from '../../../src/app/friend-store.ts';
import { loadContactFacts, loadContactFactsFor } from '../../../src/domains/social/contact-facts.repository.ts';
import { authorizeMessageEdit } from '../../../src/domains/social/contact.service.ts';
import type { ContactFacts } from '../../../src/domains/social/contact.policy.ts';
import { kyselyOn } from '../../../src/platform/db/kysely.ts';
import { orderedPair } from '../../../src/domains/social/social-records.ts';
import { createUserStore } from '../../../src/app/user-store.ts';
import { runMigrations } from '../../../src/lib/migrate.ts';
import { createTestDatabase } from '../../db-harness.ts';

const SILENT = { log() {}, info() {}, warn() {}, error() {} };

async function createStores(t: TestContext) {
  const { cleanup, databaseUrl, pool } = await createTestDatabase(t);
  await runMigrations({ databaseUrl, logger: SILENT });
  const users = createUserStore({ pool, logger: SILENT });
  const friends = createFriendStore({ pool });
  t.after(async () => {
    await cleanup();
  });
  return {
    pool,
    users,
    friends,
    facts: (a: string, b: string) => loadContactFacts(kyselyOn(pool), a, b),
    factsFor: (a: string, ids: string[]) => loadContactFactsFor(kyselyOn(pool), a, ids)
  };
}

async function makeUser(users: ReturnType<typeof createUserStore>, login: string) {
  const created = await users.createUser({ login, displayName: login, password: 'password123' });
  assert.equal(created.status, 'created', `created ${login}`);
  assert.ok(created.user);
  return created.user;
}

test('orderedPair is canonical regardless of argument order', () => {
  assert.deepEqual(orderedPair('b', 'a'), ['a', 'b']);
  assert.deepEqual(orderedPair('a', 'b'), ['a', 'b']);
});

test('sendRequest creates a pending request and lists it both ways', async (t) => {
  const { users, friends, facts } = await createStores(t);
  const alice = await makeUser(users, 'alice');
  const bob = await makeUser(users, 'bob');

  const sent = await friends.sendRequest({ requesterId: alice.id, addresseeLogin: 'bob' });
  assert.ok(sent.requestId);
  assert.equal(sent.status, 'sent');
  assert.equal(sent.user?.id, bob.id);

  const bobReqs = await friends.listRequests(bob.id);
  assert.equal(bobReqs.incoming.length, 1);
  assert.equal(bobReqs.incoming[0]?.user.id, alice.id);
  assert.equal(bobReqs.outgoing.length, 0);

  const aliceReqs = await friends.listRequests(alice.id);
  assert.equal(aliceReqs.outgoing.length, 1);
  assert.equal(aliceReqs.outgoing[0]?.user.id, bob.id);
  assert.equal(await friends.countIncomingRequests(bob.id), 1);

  // Not friends yet.
  assert.equal((await facts(alice.id, bob.id))?.friends, false);
});

test('contact facts for several people keep each pair apart', async (t) => {
  const { users, friends, factsFor } = await createStores(t);
  const [alice, friend, blocker, stranger] = await Promise.all(
    ['alice', 'friend', 'blocker', 'stranger'].map((login) => makeUser(users, login))
  );
  assert.ok(alice && friend && blocker && stranger);
  await friends.sendRequest({ requesterId: friend.id, addresseeLogin: 'alice' });
  await friends.sendRequest({ requesterId: alice.id, addresseeLogin: 'friend' });
  await friends.blockUser({ userId: blocker.id, targetId: alice.id });

  const found = await factsFor(alice.id, [friend.id, blocker.id, stranger.id, alice.id, crypto.randomUUID()]);
  const view = new Map(found.map((row) => [row.login, [row.friends, row.blocked, row.active]]));
  assert.deepEqual(Object.fromEntries(view), {
    friend: [true, false, true],
    blocker: [false, true, true],
    stranger: [false, false, true],
    alice: [false, false, false]
  });
  assert.deepEqual(await factsFor(alice.id, []), []);
});

test("contact facts for several people read each one's own allow lists", async (t) => {
  const { users, factsFor, pool } = await createStores(t);
  const [alice, writes, calls] = await Promise.all(['alice', 'writes', 'calls'].map((login) => makeUser(users, login)));
  assert.ok(alice && writes && calls);
  await kyselyOn(pool)
    .insertInto('contact_allow_list')
    .values([
      { owner_id: writes.id, allowed_id: alice.id, kind: 'messages' },
      { owner_id: calls.id, allowed_id: alice.id, kind: 'calls' }
    ])
    .execute();
  const found = await factsFor(alice.id, [writes.id, calls.id]);
  const view = new Map(found.map((row) => [row.login, [row.selectedForMessages, row.selectedForCalls]]));
  assert.deepEqual(Object.fromEntries(view), { writes: [true, false], calls: [false, true] });
});

test('sendRequest is idempotent and rejects self/missing targets', async (t) => {
  const { users, friends } = await createStores(t);
  const alice = await makeUser(users, 'alice');
  await makeUser(users, 'bob');

  assert.equal((await friends.sendRequest({ requesterId: alice.id, addresseeLogin: 'alice' })).status, 'self');
  assert.equal((await friends.sendRequest({ requesterId: alice.id, addresseeLogin: 'ghost' })).status, 'not_found');

  await friends.sendRequest({ requesterId: alice.id, addresseeLogin: 'bob' });
  assert.equal((await friends.sendRequest({ requesterId: alice.id, addresseeLogin: 'bob' })).status, 'already_sent');
});

test('sendRequest can target a user id without requiring public login exposure', async (t) => {
  const { users, friends } = await createStores(t);
  const alice = await makeUser(users, 'alice');
  const bob = await makeUser(users, 'bob');

  const sent = await friends.sendRequest({ requesterId: alice.id, addresseeUserId: bob.id });
  assert.ok(sent.requestId);
  assert.equal(sent.status, 'sent');
  assert.ok(sent.user);
  assert.equal(sent.user.id, bob.id);
  assert.equal(sent.user.login, 'bob');

  assert.equal((await friends.sendRequest({ requesterId: alice.id, addresseeUserId: alice.id })).status, 'self');
  assert.equal(
    (await friends.sendRequest({ requesterId: alice.id, addresseeUserId: crypto.randomUUID() })).status,
    'not_found'
  );
});

test('concurrent duplicate sendRequest does not throw and stays idempotent', async (t) => {
  const { users, friends } = await createStores(t);
  const alice = await makeUser(users, 'alice');
  await makeUser(users, 'bob');

  // Race two sends for the same pair: the partial unique index would raise a
  // 23505 without ON CONFLICT. Neither call should throw.
  const [a, b] = await Promise.all([
    friends.sendRequest({ requesterId: alice.id, addresseeLogin: 'bob' }),
    friends.sendRequest({ requesterId: alice.id, addresseeLogin: 'bob' })
  ]);

  const statuses = [a.status, b.status].sort();
  assert.deepEqual(statuses, ['already_sent', 'sent']);

  // Exactly one pending request survived.
  const bobReqs = await friends.listRequests(alice.id);
  assert.equal(bobReqs.outgoing.length, 1);
});

test('reverse request auto-accepts into a friendship', async (t) => {
  const { users, friends, facts } = await createStores(t);
  const alice = await makeUser(users, 'alice');
  const bob = await makeUser(users, 'bob');

  await friends.sendRequest({ requesterId: alice.id, addresseeLogin: 'bob' });
  const reverse = await friends.sendRequest({ requesterId: bob.id, addresseeLogin: 'alice' });
  assert.equal(reverse.status, 'accepted');

  assert.equal((await facts(alice.id, bob.id))?.friends, true);
  assert.equal((await friends.listRequests(alice.id)).outgoing.length, 0);
  assert.equal((await friends.listFriends(alice.id)).length, 1);
});

test('accept turns a request into a mutual friendship', async (t) => {
  const { users, friends, facts } = await createStores(t);
  const alice = await makeUser(users, 'alice');
  const bob = await makeUser(users, 'bob');

  const sent = await friends.sendRequest({ requesterId: alice.id, addresseeLogin: 'bob' });
  assert.ok(sent.requestId);
  const accepted = await friends.respondRequest({ userId: bob.id, requestId: sent.requestId, action: 'accept' });
  assert.equal(accepted.status, 'accepted');
  assert.equal(accepted.requesterId, alice.id);

  assert.equal((await facts(alice.id, bob.id))?.friends, true);
  const [bobAsFriend, ...others] = await friends.listFriends(alice.id);
  assert.ok(bobAsFriend);
  assert.equal(others.length, 0);
  assert.equal(bobAsFriend.user.id, bob.id);
  assert.equal(bobAsFriend.user.doNotDisturb, false);
  assert.equal(bobAsFriend.user.presenceStatus, 'online');
});

test('listRequests surfaces the request id (not the joined user id) so accept works', async (t) => {
  const { users, friends, facts } = await createStores(t);
  const alice = await makeUser(users, 'alice');
  const bob = await makeUser(users, 'bob');

  const sent = await friends.sendRequest({ requesterId: alice.id, addresseeLogin: 'bob' });
  assert.ok(sent.requestId);

  // Regression: `u.*` in the SELECT also exposes `id`, and duplicate column
  // names make node-postgres keep the last one — so `row.id` used to be the
  // requester's user id, breaking accept/decline ("Заявка не найдена").
  const incoming = (await friends.listRequests(bob.id)).incoming[0];
  assert.ok(incoming);
  assert.equal(incoming.id, sent.requestId);
  assert.notEqual(incoming.id, alice.id);

  const outgoing = (await friends.listRequests(alice.id)).outgoing[0];
  assert.ok(outgoing);
  assert.equal(outgoing.id, sent.requestId);
  assert.notEqual(outgoing.id, bob.id);

  // Accepting with the id the client actually has (from listRequests) succeeds.
  const accepted = await friends.respondRequest({ userId: bob.id, requestId: incoming.id, action: 'accept' });
  assert.equal(accepted.status, 'accepted');
  assert.equal((await facts(alice.id, bob.id))?.friends, true);
});

test('decline and cancel leave no friendship', async (t) => {
  const { users, friends, facts } = await createStores(t);
  const alice = await makeUser(users, 'alice');
  const bob = await makeUser(users, 'bob');

  const sent = await friends.sendRequest({ requesterId: alice.id, addresseeLogin: 'bob' });
  assert.ok(sent.requestId);
  const declined = await friends.respondRequest({ userId: bob.id, requestId: sent.requestId, action: 'decline' });
  assert.equal(declined.status, 'declined');
  assert.equal((await facts(alice.id, bob.id))?.friends, false);

  const resent = await friends.sendRequest({ requesterId: alice.id, addresseeLogin: 'bob' });
  assert.ok(resent.requestId);
  const cancelled = await friends.cancelRequest({ userId: alice.id, requestId: resent.requestId });
  assert.equal(cancelled.status, 'cancelled');
  assert.equal(cancelled.addresseeId, bob.id);
  assert.equal(await friends.countIncomingRequests(bob.id), 0);
});

test('respond/cancel reject requests the user does not own', async (t) => {
  const { users, friends } = await createStores(t);
  const alice = await makeUser(users, 'alice');
  await makeUser(users, 'bob');
  const eve = await makeUser(users, 'eve');

  const sent = await friends.sendRequest({ requesterId: alice.id, addresseeLogin: 'bob' });
  assert.ok(sent.requestId);
  // Eve can neither accept (not addressee) nor cancel (not requester).
  assert.equal(
    (await friends.respondRequest({ userId: eve.id, requestId: sent.requestId, action: 'accept' })).status,
    'not_found'
  );
  assert.equal((await friends.cancelRequest({ userId: eve.id, requestId: sent.requestId })).status, 'not_found');
});

test('removeFriend deletes the friendship for both sides', async (t) => {
  const { users, friends, facts } = await createStores(t);
  const alice = await makeUser(users, 'alice');
  const bob = await makeUser(users, 'bob');

  const sent = await friends.sendRequest({ requesterId: alice.id, addresseeLogin: 'bob' });
  assert.ok(sent.requestId);
  await friends.respondRequest({ userId: bob.id, requestId: sent.requestId, action: 'accept' });

  const removed = await friends.removeFriend({ userId: bob.id, friendId: alice.id });
  assert.equal(removed.status, 'removed');
  assert.equal((await facts(alice.id, bob.id))?.friends, false);
  assert.equal((await friends.removeFriend({ userId: bob.id, friendId: alice.id })).status, 'not_found');
});

test('direct messages thread, unread counts, and read receipts', async (t) => {
  const { users, friends } = await createStores(t);
  const alice = await makeUser(users, 'alice');
  const bob = await makeUser(users, 'bob');

  const sent = await friends.sendRequest({ requesterId: alice.id, addresseeLogin: 'bob' });
  assert.ok(sent.requestId);
  await friends.respondRequest({ userId: bob.id, requestId: sent.requestId, action: 'accept' });

  await friends.sendMessage({ senderId: alice.id, recipientId: bob.id, body: 'привет' });
  await friends.sendMessage({ senderId: alice.id, recipientId: bob.id, body: 'как дела?' });
  await friends.sendMessage({ senderId: bob.id, recipientId: alice.id, body: 'норм' });

  const thread = await friends.listThread({ userId: bob.id, peerId: alice.id });
  assert.equal(thread.length, 3);
  assert.deepEqual(
    thread.map((m) => m.body),
    ['привет', 'как дела?', 'норм']
  );

  // Bob has 2 unread from alice.
  assert.equal((await friends.getUnreadCounts(bob.id))[alice.id], 2);
  const [aliceAsFriend] = await friends.listFriends(bob.id);
  assert.ok(aliceAsFriend);
  assert.equal(aliceAsFriend.unreadCount, 2);
  assert.equal(aliceAsFriend.lastMessage?.body, 'норм');
  assert.equal(aliceAsFriend.lastMessage?.fromMe, true);

  const read = await friends.markRead({ userId: bob.id, peerId: alice.id });
  assert.equal(read.count, 2);
  assert.equal((await friends.getUnreadCounts(bob.id))[alice.id], undefined);
});

test('pending room invitations expire together when the sender leaves the room', async (t) => {
  const { users, friends } = await createStores(t);
  const alice = await makeUser(users, 'invite-alice');
  const bob = await makeUser(users, 'invite-bob');
  const roomId = 'presence-bound-room';

  const invite = await friends.sendMessage({
    senderId: alice.id,
    recipientId: bob.id,
    body: 'Приглашение в комнату',
    metadata: {
      kind: 'room-invite',
      roomId,
      roomName: 'Presence bound',
      status: 'pending',
      expiresAt: null
    }
  });
  assert.equal(invite.invite?.status, 'pending');
  assert.equal(invite.invite.expiresAt, null);

  const [expired, ...others] = await friends.expirePendingInvites({ senderId: alice.id, roomId });
  assert.equal(others.length, 0);
  assert.ok(expired);
  assert.equal(expired.id, invite.id);
  assert.equal(expired.invite?.status, 'expired');

  assert.deepEqual(await friends.expirePendingInvites({ senderId: alice.id, roomId }), []);
});

test('direct messages can only be edited atomically by their original sender', async (t) => {
  const { users, friends } = await createStores(t);
  const alice = await makeUser(users, 'edit-alice');
  const bob = await makeUser(users, 'edit-bob');

  const sent = await friends.sendMessage({ senderId: alice.id, recipientId: bob.id, body: 'before' });
  assert.equal(sent.editedAt, null);
  const authorize = (facts: ContactFacts | null) => authorizeMessageEdit(facts, { daily: 10, unanswered: 3 });

  const forbidden = await friends.editMessage({
    messageId: sent.id,
    senderId: bob.id,
    recipientId: alice.id,
    body: 'hijacked',
    authorize
  });
  assert.equal(forbidden, null);

  const edited = await friends.editMessage({
    messageId: sent.id,
    senderId: alice.id,
    recipientId: bob.id,
    body: 'after',
    authorize
  });
  assert.ok(edited);
  assert.equal(edited.body, 'after');
  assert.equal(typeof edited.editedAt, 'number');

  const [message] = await friends.listThread({ userId: bob.id, peerId: alice.id });
  assert.equal(message?.body, 'after');
  assert.equal(message.editedAt, edited.editedAt);
});

test('searchUsers matches login and display name, excludes self', async (t) => {
  const { users, friends } = await createStores(t);
  const alice = await makeUser(users, 'alice');
  await makeUser(users, 'alicia');
  await makeUser(users, 'bob');

  const results = await friends.searchUsers({ query: 'ali', excludeUserId: alice.id });
  const logins = results.map((u) => u.login).sort();
  assert.deepEqual(logins, ['alicia']);
});

test('concurrent friend acceptance and blocking cannot leave a friendship behind', async (t) => {
  const { users, friends, facts } = await createStores(t);
  const alice = await makeUser(users, 'race-alice');
  const bob = await makeUser(users, 'race-bob');
  const sent = await friends.sendRequest({ requesterId: alice.id, addresseeUserId: bob.id });
  assert.ok(sent.requestId);

  const [accepted, blocked] = await Promise.all([
    friends.respondRequest({ userId: bob.id, requestId: sent.requestId, action: 'accept' }),
    friends.blockUser({ userId: bob.id, targetId: alice.id })
  ]);

  assert.ok(['accepted', 'blocked', 'not_found'].includes(accepted.status));
  assert.ok(['blocked', 'already_blocked'].includes(blocked.status));
  assert.equal((await facts(alice.id, bob.id))?.friends, false);
  assert.equal((await facts(alice.id, bob.id))?.blocked, true);
});

test('blocking expires pending room invitations in both directions', async (t) => {
  const { users, friends } = await createStores(t);
  const alice = await makeUser(users, 'block-invite-alice');
  const bob = await makeUser(users, 'block-invite-bob');
  await friends.sendMessage({
    senderId: alice.id,
    recipientId: bob.id,
    body: 'alice invite',
    metadata: { kind: 'room-invite', roomId: 'room-a', status: 'pending' }
  });
  await friends.sendMessage({
    senderId: bob.id,
    recipientId: alice.id,
    body: 'bob invite',
    metadata: { kind: 'room-invite', roomId: 'room-b', status: 'pending' }
  });

  await friends.blockUser({ userId: alice.id, targetId: bob.id });

  const messages = await friends.listThread({ userId: alice.id, peerId: bob.id });
  assert.deepEqual(
    messages.map((message) => message.invite?.status),
    ['expired', 'expired']
  );
});

test('blocked-user projection is public-only and disappears after unblock', async (t) => {
  const { users, friends } = await createStores(t);
  const alice = await makeUser(users, 'blocked-list-alice');
  const bob = await makeUser(users, 'blocked-list-bob');
  await friends.blockUser({ userId: alice.id, targetId: bob.id });

  const [blocked, ...others] = await friends.listBlockedUsers(alice.id);
  assert.ok(blocked);
  assert.equal(others.length, 0);
  assert.equal(blocked.id, bob.id);
  assert.equal(Object.hasOwn(blocked, 'passwordHash'), false);
  assert.equal(Object.hasOwn(blocked, 'password_hash'), false);

  assert.equal((await friends.unblockUser({ userId: alice.id, targetId: bob.id })).status, 'unblocked');
  assert.deepEqual(await friends.listBlockedUserIds(alice.id), []);
  assert.deepEqual(await friends.listBlockedUsers(alice.id), []);
});

test('a pair summary counts their calls, shared rooms and, between friends, mutual friends', async (t) => {
  const { cleanup, databaseUrl, pool } = await createTestDatabase(t);
  await runMigrations({ databaseUrl, logger: SILENT });
  t.after(cleanup);
  const users = createUserStore({ pool, logger: SILENT });
  const friends = createFriendStore({ pool });
  const db = kyselyOn(pool);
  const [ada, bob, cid, dan, eve] = await Promise.all(
    ['ada', 'bob', 'cid', 'dan', 'eve'].map((login) => makeUser(users, login))
  );
  if (!ada || !bob || !cid || !dan || !eve) throw new Error('five accounts expected');
  const befriend = async (a: string, b: string) => {
    const [low, high] = orderedPair(a, b);
    await db.insertInto('friendships').values({ id: crypto.randomUUID(), user_a_id: low, user_b_id: high }).execute();
  };
  await befriend(ada.id, bob.id);
  await befriend(ada.id, cid.id);
  await befriend(bob.id, cid.id);
  await befriend(ada.id, dan.id); // only Ada's friend
  const call = (from: string, to: string, durationMs: number, deleted = false) =>
    db
      .insertInto('direct_messages')
      .values({
        id: crypto.randomUUID(),
        sender_id: from,
        recipient_id: to,
        body: '',
        metadata: JSON.stringify({ kind: 'voice-call', call: { durationMs } }),
        deleted_at: deleted ? new Date() : null
      })
      .execute();
  await call(ada.id, bob.id, 60_000);
  await call(bob.id, ada.id, 3 * 60_000);
  await call(bob.id, ada.id, 10 * 60_000, true); // deleted with the conversation
  await call(ada.id, cid.id, 99 * 60_000); // another pair
  await db
    .insertInto('rooms')
    .values([
      { id: 'room-shared', name: 'Настолки', kind: 'main' },
      { id: 'room-ada', name: 'Своя', kind: 'main' },
      { id: 'room-gone', name: 'Удалённая', kind: 'main', deleted_at: new Date() }
    ])
    .execute();
  const member = (roomId: string, userId: string) =>
    db.insertInto('room_memberships').values({ id: crypto.randomUUID(), room_id: roomId, user_id: userId });
  for (const [roomId, userId] of [
    ['room-shared', ada.id],
    ['room-shared', bob.id],
    ['room-shared', eve.id],
    ['room-ada', ada.id],
    ['room-gone', ada.id],
    ['room-gone', bob.id]
  ] as const)
    await member(roomId, userId).execute();

  const pair = await friends.pairSummary(ada.id, bob.id);
  assert.equal(typeof pair.friendsSince, 'number');
  assert.equal(pair.callMs, 4 * 60_000);
  assert.equal(pair.longestCallMs, 3 * 60_000);
  assert.deepEqual(pair.sharedRooms, [{ roomId: 'room-shared', name: 'Настолки', avatarUrl: null, members: 3 }]);
  assert.deepEqual(
    pair.mutualFriends.map((user) => user.id),
    [cid.id]
  );
  assert.equal(pair.mutualFriendCount, 1);

  // Not friends: no date and no mutual friends, rooms still count.
  const strangers = await friends.pairSummary(bob.id, eve.id);
  assert.equal(strangers.friendsSince, null);
  assert.deepEqual(strangers.mutualFriends, []);
  assert.equal(strangers.mutualFriendCount, 0);
  assert.deepEqual(
    strangers.sharedRooms.map((room) => room.roomId),
    ['room-shared']
  );
});
