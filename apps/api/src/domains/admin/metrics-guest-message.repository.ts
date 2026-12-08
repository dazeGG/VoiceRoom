import { sql } from 'kysely';
import type { Database, DatabaseTransaction } from '../../platform/db/kysely.ts';
import { lockKeys, lockXact } from '../../platform/db/locks.ts';
import { VOICE_HISTORY_KEEP_DAYS } from '@voiceroom/shared/contracts/admin';
import { DAY_MS } from './metrics-calendar.policy.ts';
import { observeGuestAction } from './metrics-conversion.repository.ts';

export async function recordGuestMessage(db: Database, message: string, guest: string, at: Date) {
  const cutoff = new Date(Date.now() - VOICE_HISTORY_KEEP_DAYS * DAY_MS);
  if (at < cutoff) return;
  await db.transaction().execute(async (trx) => {
    await lockXact(trx, lockKeys.metricsHistory);
    const erased = await trx
      .selectFrom('metrics_guest_erasures')
      .select('erased_at')
      .where('guest_hash', '=', sql<Buffer>`sha256(convert_to(${guest}, 'UTF8'))`)
      .where('erased_at', '>=', at)
      .executeTakeFirst();
    if (erased) return;
    await trx
      .insertInto('metrics_guest_messages')
      .values({ message_id: message, guest_id: guest, at })
      .onConflict((conflict) => conflict.column('message_id').doNothing())
      .execute();
    await observeGuestAction(trx, guest, at);
  });
}

export async function scrubGuestMessages(db: DatabaseTransaction, before: Date) {
  await sql`SET LOCAL voiceroom.metrics_guest_message_scrub = 'on'`.execute(db);
  await db.deleteFrom('metrics_guest_messages').where('at', '<', before).execute();
}

export async function eraseGuestMessages(db: DatabaseTransaction, guest: string) {
  await db.deleteFrom('metrics_guest_messages').where('guest_id', '=', guest).execute();
}
