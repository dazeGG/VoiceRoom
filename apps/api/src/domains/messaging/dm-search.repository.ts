// Reads across direct messages: text search over the viewer's conversations
// and one conversation's photos. Message text is stored as plain text in
// direct_messages.body; a deleted conversation's rows are gone, a deleted
// message is marked and excluded here as history excludes it.

import { sql } from 'kysely';
import type pg from 'pg';
import type { CursorTuple } from '../../platform/cursor-codec.ts';
import { kyselyOn } from '../../platform/db/kysely.ts';
import { escapeLike } from '../../platform/db/like.ts';
import { fromMicros, microsOf } from '../../platform/db/micros.ts';
import { toMillis } from '../../platform/epoch-millis.ts';
import { cleanBadge } from '../account/user-records.ts';
import { mapAttachment } from '../media/attachment.repository.ts';
import { between, mapPublicUser } from '../social/social-records.ts';

/** Where the next page of photos starts: after this attachment's place in the newest-first order. */
export type MediaAnchor = CursorTuple & { order: number };

function createDmSearchRepository({ pool }: { pool: pg.Pool }) {
  const db = kyselyOn(pool);

  // The scan is bounded by the viewer's own messages through the sender and
  // recipient thread indexes, so the substring match needs no index of its own.
  async function search({
    userId,
    peerId,
    term,
    anchor,
    limit
  }: {
    userId: string;
    peerId: string | null;
    term: string;
    anchor: CursorTuple | null;
    limit: number;
  }) {
    let query = db
      .selectFrom('direct_messages as m')
      .innerJoin('users as u', (join) =>
        join.on('u.id', '=', sql<string>`case when m.sender_id = ${userId} then m.recipient_id else m.sender_id end`)
      )
      .select([
        'm.id as message_id',
        'm.sender_id',
        'm.body',
        'm.created_at as message_at',
        'u.avatar_accent',
        'u.avatar_color_key',
        'u.avatar_key',
        'u.badge',
        'u.created_at',
        'u.display_name',
        'u.dnd',
        'u.hat_heart',
        'u.hat_worn',
        'u.id',
        'u.login',
        'u.presence_status'
      ])
      .select(microsOf('m.created_at').as('created_at_micros'))
      .where((eb) => eb.or([eb('m.sender_id', '=', userId), eb('m.recipient_id', '=', userId)]))
      .where('m.deleted_at', 'is', null)
      .where('m.body', 'ilike', `%${escapeLike(term)}%`)
      // Call entries and invitations carry a text the server wrote, not the people.
      .where(sql<boolean>`coalesce(m.metadata->>'kind', '') not in ('voice-call', 'room-invite')`);
    if (peerId) {
      query = query.where((eb) => eb.or([eb('m.sender_id', '=', peerId), eb('m.recipient_id', '=', peerId)]));
    }
    if (anchor) {
      query = query.where(sql<boolean>`(m.created_at, m.id) < (${fromMicros(anchor.createdAtMicros)}, ${anchor.id})`);
    }
    const rows = await query.orderBy('m.created_at', 'desc').orderBy('m.id', 'desc').limit(limit).execute();
    return rows.map((row) => ({
      messageId: row.message_id,
      fromMe: row.sender_id === userId,
      body: row.body,
      createdAt: toMillis(row.message_at),
      createdAtMicros: row.created_at_micros,
      peer: { ...mapPublicUser(row), badge: cleanBadge(row.badge) }
    }));
  }

  async function media({
    userId,
    peerId,
    anchor,
    limit
  }: {
    userId: string;
    peerId: string;
    anchor: MediaAnchor | null;
    limit: number;
  }) {
    let query = db
      .selectFrom('direct_messages')
      .innerJoin('message_attachments as a', 'a.direct_message_id', 'direct_messages.id')
      .selectAll('a')
      .select(['direct_messages.id as message_id', 'direct_messages.created_at as message_at'])
      .select(microsOf('direct_messages.created_at').as('message_at_micros'))
      .where(between(userId, peerId))
      .where('direct_messages.deleted_at', 'is', null)
      .where('a.deleted_at', 'is', null)
      .where('a.state', '=', 'ready')
      .where(sql<boolean>`coalesce(a.metadata->>'kind', 'image') = 'image'`);
    if (anchor) {
      const at = fromMicros(anchor.createdAtMicros);
      query = query.where(
        sql<boolean>`((direct_messages.created_at, direct_messages.id) < (${at}, ${anchor.id})
          or ((direct_messages.created_at, direct_messages.id) = (${at}, ${anchor.id}) and a.attachment_order > ${anchor.order}))`
      );
    }
    const rows = await query
      .orderBy('direct_messages.created_at', 'desc')
      .orderBy('direct_messages.id', 'desc')
      .orderBy('a.attachment_order', 'asc')
      .limit(limit)
      .execute();
    return rows.flatMap((row) => {
      const attachment = mapAttachment(row);
      if (!attachment) return [];
      return [
        {
          messageId: row.message_id,
          createdAt: toMillis(row.message_at),
          createdAtMicros: row.message_at_micros,
          attachment
        }
      ];
    });
  }

  return { search, media };
}

export type DmSearchRepository = ReturnType<typeof createDmSearchRepository>;

export { createDmSearchRepository };
