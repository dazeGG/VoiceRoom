// Answers to "how was the call?". The only writer of call_feedback, apart
// from the account deletion that forgets whose answers they were.

import { sql } from 'kysely';
import type pg from 'pg';
import { Value } from 'typebox/value';
import { kyselyOn, type Database } from '../../platform/db/kysely.ts';
import { epochMillis } from '../../platform/epoch-millis.ts';
import {
  ADMIN_CALL_FEEDBACK_LIMIT,
  CALL_FEEDBACK_CONTEXT_KEEP_DAYS,
  CALL_FEEDBACK_CONTEXT_TTL_MS,
  CALL_FEEDBACK_PLATFORMS,
  CALL_FEEDBACK_RATINGS,
  CALL_FEEDBACK_TAGS,
  CallFeedbackContext,
  CallFeedbackQuality,
  type AdminCallFeedbackEntry,
  type AdminCallFeedbackPage,
  type CallFeedbackCall,
  type CallFeedbackContextBody,
  type CallFeedbackPlatform,
  type CallFeedbackRating,
  type CallFeedbackTag
} from '@voiceroom/shared/contracts/feedback';
import { VOICE_HISTORY_KEEP_DAYS } from '@voiceroom/shared/contracts/admin';

const DAY_MS = 86_400_000;
// Client and server finish at slightly different times, including the trip over
// the socket. Refuse ambiguous stays when two ends fall inside this tolerance.
const FINISH_TOLERANCE_MS = 10_000;

/** Reject a time match when the reported duration contradicts the retained stay. */
export function consistentFeedbackDuration(joined: Date, left: Date, durationS: number): boolean {
  return Math.abs(left.getTime() - joined.getTime() - durationS * 1000) <= FINISH_TOLERANCE_MS;
}

export type NewCallFeedback = {
  userId: string | null;
  /** A guest's lasting browser id; null for an account or a guest that sent none. */
  guestId: string | null;
  rating: CallFeedbackRating;
  tags: CallFeedbackTag[];
  comment: string;
  call: Omit<CallFeedbackCall, 'guestId'>;
};

/** An answer as stored, with whose it was for finding the stay it is about. */
export type StoredCallFeedback = Omit<AdminCallFeedbackEntry, 'stay'> & {
  userId: string | null;
  guestId: string | null;
};

// The table's CHECK constraints keep these columns to the contract's values;
// the guards only tell the compiler so.
const RATINGS: ReadonlySet<string> = new Set(CALL_FEEDBACK_RATINGS);
const TAGS: ReadonlySet<string> = new Set(CALL_FEEDBACK_TAGS);
const PLATFORMS: ReadonlySet<string> = new Set(CALL_FEEDBACK_PLATFORMS);
const isRating = (value: string): value is CallFeedbackRating => RATINGS.has(value);
const isTag = (value: string): value is CallFeedbackTag => TAGS.has(value);
const isPlatform = (value: string): value is CallFeedbackPlatform => PLATFORMS.has(value);

/** Erases old ordinary feedback in the transaction that prunes the private room. */
export async function deletePrivateRoomFeedback(db: Database, roomId: string): Promise<void> {
  await db.deleteFrom('call_feedback').where('room_id', '=', roomId).execute();
}

export function createCallFeedbackRepository({ pool }: { pool: pg.Pool }) {
  const db = kyselyOn(pool);
  const privateRooms = db.selectFrom('rooms').select('id').where('kind', '=', 'call');

  async function insert(input: NewCallFeedback): Promise<string | null> {
    const room = await db.selectFrom('rooms').select('kind').where('id', '=', input.call.roomId).executeTakeFirst();
    if (room?.kind === 'call') return null;
    const saved = await db
      .insertInto('call_feedback')
      .values({
        user_id: input.userId,
        guest_id: input.userId ? null : input.guestId,
        rating: input.rating,
        tags: input.tags,
        comment: input.comment,
        room_id: input.call.roomId,
        duration_s: input.call.durationS,
        peers: input.call.peers,
        platform: input.call.platform,
        quality: input.call.quality ? JSON.stringify(input.call.quality) : null
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    return saved.id;
  }

  async function attachContext(
    userId: string | null,
    ipKey: string,
    body: CallFeedbackContextBody,
    now: number
  ): Promise<boolean> {
    const endedAt = now - body.endedAgoMs;
    const earliest = new Date(endedAt - FINISH_TOLERANCE_MS);
    const latest = new Date(Math.min(now, endedAt + FINISH_TOLERANCE_MS));
    let candidates = db
      .selectFrom('call_feedback as f')
      .innerJoin('voice_sessions as s', 's.room_id', 'f.room_id')
      .select(['s.id', 's.joined_at', 's.left_at', 'f.duration_s'])
      .where('f.id', '=', body.feedbackId)
      .where('f.rating', '=', 'bad')
      .where('f.duration_s', '>=', 60)
      .where('f.peers', '>', 0)
      .where('f.created_at', '>', new Date(now - CALL_FEEDBACK_CONTEXT_TTL_MS))
      .where('f.created_at', '>=', earliest)
      .where('s.client_id', '=', body.clientId)
      .where('s.room_kind', '=', 'main')
      .where('s.metrics_admitted_at', 'is not', null)
      .where('s.joined_at', '>', new Date(now - VOICE_HISTORY_KEEP_DAYS * DAY_MS))
      .where('s.left_at', '>=', earliest)
      .where('s.left_at', '<=', latest)
      .whereRef('s.left_at', '<=', 'f.created_at');
    if (userId) {
      candidates = candidates.where('f.user_id', '=', userId).where('s.user_id', '=', userId);
    } else {
      candidates = candidates
        .where('f.user_id', 'is', null)
        .where('s.user_id', 'is', null)
        .where('f.guest_id', '=', body.clientId)
        .whereRef('s.guest_id', '=', 'f.guest_id')
        .where('s.ip_key', '=', ipKey);
    }
    const [stay, ambiguous] = await candidates.limit(2).execute();
    if (!stay || ambiguous || !consistentFeedbackDuration(stay.joined_at, stay.left_at, stay.duration_s)) return false;
    const expiresAt = new Date(
      Math.min(
        now + CALL_FEEDBACK_CONTEXT_KEEP_DAYS * DAY_MS,
        stay.joined_at.getTime() + VOICE_HISTORY_KEEP_DAYS * DAY_MS
      )
    );
    const saved = await db
      .insertInto('call_feedback_context')
      .values({
        feedback_id: body.feedbackId,
        stay_id: stay.id,
        expires_at: expiresAt,
        context: JSON.stringify(body.context)
      })
      .onConflict((conflict) => conflict.doNothing())
      .returning('stay_id')
      .executeTakeFirst();
    if (saved) return true;
    // A replay of this reference for the same stay succeeds without changing it.
    return Boolean(
      await db
        .selectFrom('call_feedback_context')
        .select('stay_id')
        .where('feedback_id', '=', body.feedbackId)
        .where('stay_id', '=', stay.id)
        .where('expires_at', '>', new Date(now))
        .executeTakeFirst()
    );
  }

  function listContextForStays(stayIds: readonly string[], now = Date.now()) {
    return readFeedbackContext(db, stayIds, now);
  }

  async function pruneContext(now: Date): Promise<void> {
    await db.deleteFrom('call_feedback_context').where('expires_at', '<=', now).execute();
  }

  /** The ratings and tags of every answer since `since`. */
  async function summarize(since: Date): Promise<AdminCallFeedbackPage['summary']> {
    const ratings = await db
      .selectFrom('call_feedback')
      .select(['rating', (eb) => eb.fn.countAll<string>().as('count')])
      .where('created_at', '>=', since)
      .where('room_id', 'not in', privateRooms)
      .groupBy('rating')
      .execute();
    const tags = await sql<{ tag: string; count: string }>`
      SELECT tag, count(*) AS count
      FROM call_feedback, unnest(call_feedback.tags) AS tag
      WHERE call_feedback.created_at >= ${since}
        AND call_feedback.room_id NOT IN (${privateRooms})
      GROUP BY tag
      ORDER BY count DESC, tag ASC
    `.execute(db);
    const count = (rating: CallFeedbackRating) => Number(ratings.find((row) => row.rating === rating)?.count ?? 0);
    return {
      good: count('good'),
      bad: count('bad'),
      tags: tags.rows.flatMap((row) => (isTag(row.tag) ? [{ tag: row.tag, count: Number(row.count) }] : []))
    };
  }

  /** The newest answers since `since`, with who gave them and the room as it stands now. */
  async function listRecent(since: Date, rating: CallFeedbackRating | null): Promise<StoredCallFeedback[]> {
    let query = answers().where('f.created_at', '>=', since);
    if (rating) query = query.where('f.rating', '=', rating);
    const rows = await query
      .orderBy('f.created_at', 'desc')
      .orderBy('f.id', 'desc')
      .limit(ADMIN_CALL_FEEDBACK_LIMIT)
      .execute();
    return rows.flatMap(toStored);
  }

  /** The answers in a room over a span: those about one call, in the order they came. */
  async function listForRoomSpan(roomId: string, from: Date, until: Date): Promise<StoredCallFeedback[]> {
    const rows = await answers()
      .where('f.room_id', '=', roomId)
      .where('f.created_at', '>=', from)
      .where('f.created_at', '<', until)
      .orderBy('f.created_at')
      .orderBy('f.id')
      .limit(ADMIN_CALL_FEEDBACK_LIMIT)
      .execute();
    return rows.flatMap(toStored);
  }

  /** Answers older than `cutoff` stop saying whose they were; returns how many changed. */
  async function forgetAuthorsBefore(cutoff: Date): Promise<number> {
    const result = await db
      .updateTable('call_feedback')
      .set({ user_id: null, guest_id: null })
      .where((eb) => eb.or([eb('user_id', 'is not', null), eb('guest_id', 'is not', null)]))
      .where('created_at', '<', cutoff)
      .executeTakeFirst();
    return Number(result.numUpdatedRows);
  }

  return Object.freeze({
    insert,
    attachContext,
    listContextForStays,
    pruneContext,
    summarize,
    listRecent,
    listForRoomSpan,
    forgetAuthorsBefore
  });

  function answers() {
    return db
      .selectFrom('call_feedback as f')
      .leftJoin('users as u', 'u.id', 'f.user_id')
      .leftJoin('rooms as r', (join) => join.onRef('r.id', '=', 'f.room_id').on('r.deleted_at', 'is', null))
      .where('f.room_id', 'not in', privateRooms)
      .select([
        'f.id',
        'f.rating',
        'f.tags',
        'f.comment',
        'f.created_at',
        'f.room_id',
        'f.duration_s',
        'f.peers',
        'f.platform',
        'f.quality',
        'f.user_id',
        'f.guest_id',
        'u.id as author_id',
        'u.login as author_login',
        'u.display_name as author_display_name',
        'r.name as room_name'
      ]);
  }

  function toStored(row: Awaited<ReturnType<ReturnType<typeof answers>['execute']>>[number]): StoredCallFeedback[] {
    {
      const { platform, quality } = row;
      const answer = row.rating;
      if (!isRating(answer) || !isPlatform(platform)) return [];
      return [
        {
          id: row.id,
          rating: answer,
          tags: row.tags.filter(isTag),
          comment: row.comment,
          createdAt: epochMillis(row.created_at) ?? 0,
          author:
            row.author_id && row.author_login
              ? {
                  userId: row.author_id,
                  login: row.author_login,
                  displayName: row.author_display_name || row.author_login
                }
              : null,
          roomId: row.room_id,
          roomName: row.room_name ?? null,
          durationS: row.duration_s,
          peers: row.peers,
          platform,
          quality: Value.Check(CallFeedbackQuality, quality) ? quality : null,
          userId: row.user_id,
          guestId: row.guest_id
        }
      ];
    }
  }
}

export type CallFeedbackRepository = ReturnType<typeof createCallFeedbackRepository>;

/** Evidence for an already authorized diagnostic report, keyed by stay id. */
export async function readFeedbackContext(db: Database, stayIds: readonly string[], now: number) {
  if (stayIds.length === 0) return [];
  const rows = await db
    .selectFrom('call_feedback_context as c')
    .innerJoin('voice_sessions as s', 's.id', 'c.stay_id')
    .select(['c.feedback_id', 'c.stay_id', 'c.context'])
    .where('c.stay_id', 'in', stayIds)
    .where('c.expires_at', '>', new Date(now))
    .where('s.room_id', 'is not', null)
    .execute();
  return rows.flatMap((row) =>
    Value.Check(CallFeedbackContext, row.context)
      ? [{ feedbackId: row.feedback_id, stayId: row.stay_id, context: row.context }]
      : []
  );
}
