// Which accounts were active on which day, and from which kind of client. The
// only writer of user_activity_days (the account deletion purge aside).

import type pg from 'pg';
import { sql } from 'kysely';
import type { ClientKind } from '@voiceroom/shared/contracts/admin';
import { kyselyOn, type Database } from '../../platform/db/kysely.ts';

export type ActivityMark = {
  userId: string;
  /** The calendar day, YYYY-MM-DD. */
  day: string;
  /** Null when the client is unknown (a socket still open from an earlier day). */
  client: ClientKind | null;
};

export function createActivityRepository({ pool }: { pool: pg.Pool }) {
  const db = kyselyOn(pool);

  /** Marks each account active on its day; a client seen once that day stays marked. */
  async function recordActivity(marks: ActivityMark[]): Promise<void> {
    if (marks.length === 0) return;
    await db
      .insertInto('user_activity_days')
      .values(
        marks.map((mark) => ({
          user_id: mark.userId,
          day: mark.day,
          desktop_app: mark.client === 'desktop_app',
          mobile: mark.client === 'mobile' || mark.client === 'mobile_app',
          browser: mark.client === 'browser'
        }))
      )
      .onConflict((conflict) =>
        conflict.columns(['user_id', 'day']).doUpdateSet({
          desktop_app: sql<boolean>`user_activity_days.desktop_app OR excluded.desktop_app`,
          mobile: sql<boolean>`user_activity_days.mobile OR excluded.mobile`,
          browser: sql<boolean>`user_activity_days.browser OR excluded.browser`
        })
      )
      .execute();
  }

  return Object.freeze({ recordActivity, forgetBefore: (cutoffDay: string) => forgetActivityBefore(db, cutoffDay) });
}

export type ActivityRepository = ReturnType<typeof createActivityRepository>;

/** Forgets the marks before a materialized Moscow day. */
export async function forgetActivityBefore(db: Database, cutoffDay: string, completeThrough?: string): Promise<number> {
  const result = await db
    .deleteFrom('user_activity_days')
    .where('day', '<', sql<Date>`${cutoffDay}::date`)
    .$if(completeThrough !== undefined, (query) =>
      query.where('metrics_late', '=', false).where(sql<boolean>`day + 30 <= ${completeThrough}::date`)
    )
    .executeTakeFirst();
  return Number(result.numDeletedRows);
}

export async function clearLateActivityDays(db: Database, asOfDay: string): Promise<void> {
  await db
    .updateTable('user_activity_days')
    .set({ metrics_late: false })
    .where('metrics_late', '=', true)
    .where('day', '<=', sql<Date>`${asOfDay}::date`)
    .execute();
}
