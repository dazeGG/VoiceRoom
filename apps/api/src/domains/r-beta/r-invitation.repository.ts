import type { Database } from '../../platform/db/kysely.ts';

export function createRInvitationRepository(db: Database) {
  /** Whether the account has a stay in voice from VoiceRoom R (voice_sessions_user_idx). */
  async function hasUsedR(userId: string): Promise<boolean> {
    const stay = await db
      .selectFrom('voice_sessions')
      .select('id')
      .where('user_id', '=', userId)
      .where('client', '=', 'desktop_rust')
      .limit(1)
      .executeTakeFirst();
    return Boolean(stay);
  }

  return { hasUsedR };
}
