// PostgreSQL advisory locks. Every key lives here, so two writers that
// must exclude each other name the same builder instead of repeating a string.

import { sql } from 'kysely';
import type pg from 'pg';
import { kyselyOn, type Database } from './kysely.ts';

export const lockKeys = {
  metricsHistory: 'voice-room:metrics-history',
  metricsGuest: (guestId: string) => `voice-room:metrics-intake-guest:${guestId}`,
  metricsGuestClaim: (guestId: string) => `voice-room:metrics-guest-claim:${guestId}`,
  metricsAccountLink: (accountId: string, roomId: string) => `voice-room:metrics-intake-link:${accountId}:${roomId}`,
  pushTarget: (provider: string, target: string) => `voice-room:push-target:${provider}:${target}`,
  // Every ban writer takes this before roomBans (always admission first), so a ban and the
  // membership write for the same room wait for each other.
  admission: (roomId: string) => `voice-room:admission:${roomId}`,
  // Bans in one room: the cap and the one-live-ban-per-subject rule hold under concurrent bans.
  roomBans: (roomId: string) => `voice-room:room-bans:${roomId}`,
  // One account's membership in one room.
  membership: (roomId: string, userId: string) => `voice-room:membership:${roomId}:${userId}`,
  // Two accounts' friendship and invite state; the ids come ordered.
  userPair: (low: string, high: string) => `voice-room:user-pair:${low}:${high}`,
  dmNewChat: (sender: string) => `voice-room:dm-new-chat:${sender}`,
  // Ring creation takes request identity after userPair, even for different recipients.
  ringRequest: (caller: string, requestId: string) => `voice-room:ring-request:${caller}:${requestId.toLowerCase()}`
};

/** Holds until the caller's transaction ends. */
export async function lockXact(db: Database, key: string): Promise<void> {
  await sql`SELECT pg_advisory_xact_lock(hashtext(${key}))`.execute(db);
}

/** Skips a key already held by another transaction. */
export async function tryLockXact(db: Database, key: string): Promise<boolean> {
  const result = await sql<{ locked: boolean }>`SELECT pg_try_advisory_xact_lock(hashtext(${key})) AS locked`.execute(
    db
  );
  return result.rows[0]?.locked === true;
}

/** Orders a repeatable-read transaction with writers before its snapshot starts. */
export async function trySessionLock<T>(
  pool: pg.Pool,
  key: string,
  work: (db: Database) => Promise<T>
): Promise<T | null> {
  const client = await pool.connect();
  const db = kyselyOn(client);
  let unlocked = false;
  try {
    const result = await sql<{ locked: boolean }>`SELECT pg_try_advisory_lock(hashtext(${key})) AS locked`.execute(db);
    if (result.rows[0]?.locked !== true) {
      unlocked = true;
      return null;
    }
    try {
      return await work(db);
    } finally {
      const released = await sql<{ unlocked: boolean }>`SELECT pg_advisory_unlock(hashtext(${key})) AS unlocked`
        .execute(db)
        .catch(() => undefined);
      unlocked = released?.rows[0]?.unlocked === true;
    }
  } finally {
    client.release(!unlocked);
  }
}
