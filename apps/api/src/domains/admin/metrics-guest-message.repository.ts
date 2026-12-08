import { sql } from 'kysely';
import type { Database, DatabaseTransaction } from '../../platform/db/kysely.ts';
import { lockKeys, lockXact } from '../../platform/db/locks.ts';
import { VOICE_HISTORY_KEEP_DAYS } from '@voiceroom/shared/contracts/admin';
import { createLogger } from '../../lib/logger.ts';
import { DAY_MS } from './metrics-calendar.policy.ts';
import { tryMetricsCapture } from './metrics-capture.policy.ts';
import { boundConversionSql, erasedAfter, observeGuestAction } from './metrics-conversion.repository.ts';

export function createGuestMessageCapture(db: Database) {
  const logger = createLogger();
  return async (message: string, guest: string, at: Date) => {
    if (+at < Date.now() - VOICE_HISTORY_KEEP_DAYS * DAY_MS) return;
    const release = tryMetricsCapture();
    if (!release) return;
    try {
      await db.transaction().execute(async (trx) => {
        await boundConversionSql(trx);
        await lockXact(trx, lockKeys.metricsGuest(guest));
        if (await erasedAfter(trx, guest, at)) return;
        await trx
          .insertInto('metrics_guest_messages')
          .values({ message_id: message, guest_id: guest, at })
          .onConflict((conflict) => conflict.column('message_id').doNothing())
          .execute();
        await observeGuestAction(trx, guest, at);
      });
    } catch {
      logger.warn('could not record guest message metrics');
    } finally {
      release();
    }
  };
}

export async function scrubGuestMessages(db: DatabaseTransaction, before: Date) {
  await sql`SET LOCAL voiceroom.metrics_guest_message_scrub = 'on'`.execute(db);
  await db.deleteFrom('metrics_guest_messages').where('at', '<', before).execute();
}

export async function eraseGuestMessages(db: DatabaseTransaction, guest: string) {
  await db.deleteFrom('metrics_guest_messages').where('guest_id', '=', guest).execute();
}
