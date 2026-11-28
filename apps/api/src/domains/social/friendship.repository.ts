// Friendships: who is whose friend, the friend list with each thread's last
// message and unread count, user search, and ending a friendship.

import crypto from 'node:crypto';
import { OFFICIAL_ACCOUNT_ID } from '@voiceroom/shared/official-account';
import { sql } from 'kysely';
import type pg from 'pg';
import { kyselyOn, withTransaction, type Database, type Queryable } from '../../platform/db/kysely.ts';
import { escapeLike } from '../../platform/db/like.ts';
import { avatarUrl } from '../../lib/avatar-url.ts';
import {
  between,
  friendOf,
  inviteKind,
  lockUserPair,
  mapInvite,
  mapPublicUser,
  now,
  orderedPair
} from './social-records.ts';
import { epochMillis } from '../../platform/epoch-millis.ts';
import { unreadCountsFor } from '../messaging/dm-thread.repository.ts';
import { isRecord } from '@voiceroom/shared/guards';

export async function friendsOn(q: Database, a: string, b: string): Promise<boolean> {
  const [low, high] = orderedPair(a, b);
  const row = await q
    .selectFrom('friendships')
    .select('id')
    .where('user_a_id', '=', low)
    .where('user_b_id', '=', high)
    .executeTakeFirst();
  return Boolean(row);
}

export async function insertFriendship(q: Database, a: string, b: string): Promise<void> {
  const [low, high] = orderedPair(a, b);
  await q
    .insertInto('friendships')
    .values({ id: crypto.randomUUID(), user_a_id: low, user_b_id: high, created_at: now })
    .onConflict((oc) => oc.columns(['user_a_id', 'user_b_id']).doNothing())
    .execute();
}

export function createFriendshipRepository({ pool }: { pool: pg.Pool }) {
  const db = kyselyOn(pool);
  const on = (client?: Queryable): Database => (client ? kyselyOn(client) : db);

  async function getFriendIds(userId: string, client?: Queryable): Promise<string[]> {
    const rows = await on(client)
      .selectFrom('friendships')
      .select(friendOf(userId).as('friend_id'))
      .where((eb) => eb.or([eb('user_a_id', '=', userId), eb('user_b_id', '=', userId)]))
      .execute();
    return rows.map((row) => row.friend_id);
  }

  function areFriends(a: string, b: string, client?: Queryable): Promise<boolean> {
    return friendsOn(on(client), a, b);
  }

  // Friend list enriched with the last DM and unread count, ready for the
  // sidebar/home. Online status is layered on at the route level from the
  // in-memory presence registry.
  async function listFriends(userId: string) {
    const friends = await db
      .selectFrom('friendships as f')
      .innerJoin('users as u', (join) =>
        join.on(sql<boolean>`u.id = CASE WHEN f.user_a_id = ${userId} THEN f.user_b_id ELSE f.user_a_id END`)
      )
      .selectAll('u')
      .select('f.created_at as friends_since')
      .where((eb) => eb.or([eb('f.user_a_id', '=', userId), eb('f.user_b_id', '=', userId)]))
      .orderBy(sql`lower(coalesce(u.display_name, u.login))`)
      .execute();

    const unread = new Map(Object.entries(await unreadCountsFor(db, userId)));

    const last = await db
      .selectFrom((eb) =>
        eb
          .selectFrom('direct_messages')
          .select([
            sql<string>`CASE WHEN sender_id = ${userId} THEN recipient_id ELSE sender_id END`.as('peer'),
            'id',
            'body',
            'metadata',
            'created_at',
            'sender_id'
          ])
          .where((w) => w.or([w('sender_id', '=', userId), w('recipient_id', '=', userId)]))
          .where('deleted_at', 'is', null)
          .where(sql<boolean>`metadata->>'kind' IS DISTINCT FROM 'voice-call'`)
          .as('t')
      )
      .distinctOn('peer')
      .selectAll()
      .orderBy('peer')
      .orderBy('created_at', 'desc')
      .orderBy('id', 'desc')
      .execute();
    const lastMessage = new Map(
      last.map((row) => {
        const invite = mapInvite(isRecord(row.metadata) ? row.metadata : null);
        return [
          row.peer,
          {
            id: row.id,
            body: row.body,
            createdAt: epochMillis(row.created_at),
            fromMe: row.sender_id === userId,
            ...(invite ? { invite } : {})
          }
        ] as const;
      })
    );

    return friends.map((row) => ({
      user: mapPublicUser(row),
      friendsSince: epochMillis(row.friends_since),
      unreadCount: unread.get(row.id) || 0,
      lastMessage: lastMessage.get(row.id) || null
    }));
  }

  // --- Search -------------------------------------------------------------
  async function searchUsers({
    query,
    excludeUserId,
    limit = 20
  }: {
    query: unknown;
    excludeUserId: string;
    limit?: number;
  }) {
    const term = typeof query === 'string' ? query.trim() : '';
    if (!term) return [];
    const pattern = `%${escapeLike(term.toLowerCase())}%`;
    const rows = await db
      .selectFrom('users')
      .selectAll()
      .where('id', '<>', excludeUserId)
      // People search and «Новый чат» never offer the official account.
      .where('id', '<>', OFFICIAL_ACCOUNT_ID)
      .where('deletion_requested_at', 'is', null)
      .where('deleted_at', 'is', null)
      .where((eb) =>
        eb.or([
          sql<boolean>`lower(login) LIKE ${pattern} ESCAPE '\\'`,
          sql<boolean>`lower(display_name) LIKE ${pattern} ESCAPE '\\'`
        ])
      )
      .orderBy(sql`lower(login) = ${term.toLowerCase()}`, 'desc')
      .orderBy(sql`lower(login)`)
      .limit(limit)
      .execute();
    return rows.map(mapPublicUser);
  }

  async function removeFriend({ userId, friendId }: { userId: string; friendId: string }) {
    const [low, high] = orderedPair(userId, friendId);
    const result = await withTransaction(db, async (tx) => {
      await lockUserPair(tx, low, high);
      return tx.deleteFrom('friendships').where('user_a_id', '=', low).where('user_b_id', '=', high).executeTakeFirst();
    });
    if (result.numDeletedRows === 0n) return { status: 'not_found' as const };
    return { status: 'removed' as const };
  }

  // What two accounts share, for the profile's «Вы вдвоём»: since when they are friends, their 1:1 calls,
  // the permanent rooms both are members of and, between friends only, the friends they have in common.
  async function pairSummary(userId: string, peerId: string) {
    const [low, high] = orderedPair(userId, peerId);
    const friendship = await db
      .selectFrom('friendships')
      .select('created_at')
      .where('user_a_id', '=', low)
      .where('user_b_id', '=', high)
      .executeTakeFirst();
    const durationMs = sql<string>`coalesce((metadata#>>'{call,durationMs}')::bigint, 0)`;
    const calls = await db
      .selectFrom('direct_messages')
      .select([
        sql<string>`coalesce(sum(${durationMs}), 0)::text`.as('total'),
        sql<string>`coalesce(max(${durationMs}), 0)::text`.as('longest')
      ])
      .where(between(userId, peerId))
      .where('deleted_at', 'is', null)
      .where(inviteKind, '=', 'voice-call')
      .executeTakeFirstOrThrow();
    const rooms = await db
      .selectFrom('rooms as r')
      .innerJoin('room_memberships as mine', (join) =>
        join.onRef('mine.room_id', '=', 'r.id').on('mine.user_id', '=', userId)
      )
      .innerJoin('room_memberships as theirs', (join) =>
        join.onRef('theirs.room_id', '=', 'r.id').on('theirs.user_id', '=', peerId)
      )
      .select((eb) => [
        'r.id',
        'r.name',
        'r.avatar_key',
        eb
          .selectFrom('room_memberships as m')
          .select(sql<string>`count(*)::text`.as('n'))
          .whereRef('m.room_id', '=', 'r.id')
          .as('members')
      ])
      .where('r.kind', '=', 'main')
      .where('r.deleted_at', 'is', null)
      .orderBy(sql`lower(r.name)`)
      .limit(MAX_SHARED)
      .execute();
    const mine = friendOfRow('mine', userId);
    const mutual = friendship
      ? await db
          .selectFrom('friendships as mine')
          .innerJoin('friendships as theirs', (join) =>
            join.on(sql<boolean>`${mine} = ${friendOfRow('theirs', peerId)}`)
          )
          .innerJoin('users as u', (join) => join.on(sql<boolean>`u.id = ${mine}`))
          .selectAll('u')
          .where((eb) => eb.or([eb('mine.user_a_id', '=', userId), eb('mine.user_b_id', '=', userId)]))
          .where((eb) => eb.or([eb('theirs.user_a_id', '=', peerId), eb('theirs.user_b_id', '=', peerId)]))
          .where('u.deleted_at', 'is', null)
          .where('u.id', 'not in', [userId, peerId, OFFICIAL_ACCOUNT_ID])
          .orderBy(sql`lower(coalesce(nullif(u.display_name, ''), u.login))`)
          .execute()
      : [];
    return {
      friendsSince: friendship ? epochMillis(friendship.created_at) : null,
      callMs: Number(calls.total),
      longestCallMs: Number(calls.longest),
      sharedRooms: rooms.map((room) => ({
        roomId: room.id,
        name: room.name,
        avatarUrl: avatarUrl(room.avatar_key),
        members: Number(room.members ?? 0)
      })),
      mutualFriends: mutual.slice(0, MAX_SHARED).map(mapPublicUser),
      mutualFriendCount: mutual.length
    };
  }

  return { getFriendIds, areFriends, listFriends, searchUsers, removeFriend, pairSummary };
}

const MAX_SHARED = 20;

// The other side of an aliased friendship row, seen from `userId`.
function friendOfRow(alias: 'mine' | 'theirs', userId: string) {
  const a = sql.ref(`${alias}.user_a_id`);
  const b = sql.ref(`${alias}.user_b_id`);
  return sql<string>`CASE WHEN ${a} = ${userId} THEN ${b} ELSE ${a} END`;
}
