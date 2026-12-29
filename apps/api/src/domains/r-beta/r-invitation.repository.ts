import type { Database } from '../../platform/db/kysely.ts';
import { usedR } from '../account/user.repository.ts';
import { isRTester, rUserAgent } from './r-access.repository.ts';

export function createRInvitationRepository(db: Database) {
  async function canApply(userId: string): Promise<boolean> {
    if (await isRTester(db, userId)) return false;
    const [history, stay, session] = await Promise.all([
      db.selectFrom('users').select('id').where('id', '=', userId).where(usedR).executeTakeFirst(),
      db
        .selectFrom('voice_sessions')
        .select('id')
        .where('user_id', '=', userId)
        .where('client', '=', 'desktop_rust')
        .limit(1)
        .executeTakeFirst(),
      db.selectFrom('sessions').select('id').where('user_id', '=', userId).where(rUserAgent).limit(1).executeTakeFirst()
    ]);
    return !history && !stay && !session;
  }

  return { canApply };
}
