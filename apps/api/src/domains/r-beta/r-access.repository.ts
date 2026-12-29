import { sql } from 'kysely';
import type { Database } from '../../platform/db/kysely.ts';

export const rUserAgent = sql<boolean>`user_agent ilike '%VoiceRoomRust/%'`;

export async function isRTester(db: Database, userId: string): Promise<boolean> {
  return Boolean(await db.selectFrom('r_testers').select('user_id').where('user_id', '=', userId).executeTakeFirst());
}
