// Sessions: issuing a session token, resolving it on each request (and
// touching it at most hourly), listing and revoking an account's sessions.

import { requireRTester, type RAccess } from '../r-beta/r-access.policy.ts';
import { isOfficialAccount } from '@voiceroom/shared/official-account';
import { DESKTOP_ACTIVATION_SESSION_MS } from '@voiceroom/shared/contracts/desktop-telemetry';
import { dropEndedSessionPushes } from '../notifications/push-subscription.repository.ts';
import { lockUser, recordRUse } from './user.repository.ts';
import { SessionIssuanceError, type CredentialProof } from './session-proof.ts';
import { sql } from 'kysely';
import type pg from 'pg';
import { isUuid } from '@voiceroom/shared/validation';
import { kyselyOn, type DatabaseTransaction } from '../../platform/db/kysely.ts';
import { epochMillis, toDate } from '../../platform/epoch-millis.ts';
import { LOG_EVENTS } from '../../lib/log-events.ts';
import { createLogger } from '../../lib/logger.ts';
import { clientKind, describeUserAgent, isDesktopAppUserAgent } from '@voiceroom/shared/account-security';
import {
  DEFAULT_SESSION_TTL_MS,
  SESSION_TOUCH_INTERVAL_MS,
  type UserStoreLogger,
  activeBlock,
  cleanLocationLabel,
  cleanUserAgent,
  createSessionToken,
  desktopAppSeen,
  hasMetadataKey,
  hashSessionToken,
  storedUser
} from './user-records.ts';

/** The caller holds the account lock, shared with session issuance. */
export async function revokeRSessions(trx: DatabaseTransaction, userId: string): Promise<string[]> {
  const sessions = await trx
    .selectFrom('sessions')
    .select(['id', 'user_agent'])
    .where('user_id', '=', userId)
    .execute();
  const tokenHashes = sessions
    .filter((session) => clientKind(session.user_agent) === 'desktop_rust')
    .map((session) => session.id);
  if (tokenHashes.length) {
    await recordRUse(trx, userId);
    await trx.deleteFrom('sessions').where('id', 'in', tokenHashes).execute();
    await dropEndedSessionPushes(trx, userId);
  }
  return tokenHashes;
}

export function createSessionRepository({
  pool,
  rAccess = 'open',
  sessionTtlMs = DEFAULT_SESSION_TTL_MS,
  logger = createLogger({ name: 'api' })
}: {
  pool: pg.Pool;
  rAccess?: RAccess;
  sessionTtlMs?: number | undefined;
  logger?: UserStoreLogger | undefined;
}) {
  const db = kyselyOn(pool);

  async function createSession({
    credentialProof,
    now,
    token = createSessionToken(),
    userAgent = '',
    locationLabel = ''
  }: {
    credentialProof: CredentialProof;
    now?: number;
    token?: string;
    userAgent?: string;
    locationLabel?: unknown;
  }) {
    return db.transaction().execute(async (trx) => {
      const { userId, passwordHash } = credentialProof;
      const row = await lockUser(trx, 'id', userId);
      if (!row || row.password_hash !== passwordHash) throw new SessionIssuanceError({ status: 'invalid_credentials' });
      const user = storedUser(row);
      const at = Date.now();
      // The official account never gets a session, whatever proof is offered.
      if (user.deletedAt !== null || isOfficialAccount(user))
        throw new SessionIssuanceError({ status: 'invalid_credentials' });
      const block = activeBlock(user, at);
      if (block)
        throw new SessionIssuanceError({ status: 'blocked', blockedUntil: block.until, blockReason: block.reason });
      if (user.deletionRequestedAt !== null)
        throw new SessionIssuanceError({ status: 'deletion_pending', deletionRequestedAt: user.deletionRequestedAt });
      await requireRTester(trx, userId, rAccess, userAgent);
      now ??= at;
      const expiresAt = now + sessionTtlMs;
      const tokenHash = hashSessionToken(token);
      const sessionRow = await trx
        .insertInto('sessions')
        .values({
          id: tokenHash,
          user_id: userId,
          created_at: toDate(now),
          last_seen_at: toDate(now),
          expires_at: toDate(expiresAt),
          user_agent: cleanUserAgent(userAgent),
          location_label: cleanLocationLabel(locationLabel)
        })
        .returning('public_id')
        .executeTakeFirstOrThrow();
      if (clientKind(userAgent) === 'desktop_rust') await recordRUse(trx, userId);
      if (isDesktopAppUserAgent(userAgent)) {
        await trx
          .updateTable('users')
          .set({ metadata: desktopAppSeen(now) })
          .where('id', '=', userId)
          .where((eb) => eb.not(hasMetadataKey('desktopAppSeenAt')))
          .execute();
      }
      return { expiresAt, publicId: sessionRow.public_id, token, tokenHash };
    });
  }

  // `userAgent` and `resolveLocation` only feed the hourly touch, so a request
  // never waits on a location lookup and an unchanged session is not rewritten.
  async function getSessionUser(
    token: unknown,
    now: number = Date.now(),
    { userAgent, resolveLocation }: { userAgent?: string; resolveLocation?: () => unknown } = {}
  ) {
    if (typeof token !== 'string' || !token) return null;
    const tokenHash = hashSessionToken(token);
    const row = await db
      .selectFrom('sessions as s')
      .innerJoin('users as u', 'u.id', 's.user_id')
      .selectAll('u')
      .select([
        's.expires_at as session_expires_at',
        's.last_seen_at as session_last_seen_at',
        's.public_id as session_public_id'
      ])
      .where('s.id', '=', tokenHash)
      .where('s.expires_at', '>', toDate(now))
      .executeTakeFirst();
    if (!row) return null;
    const user = storedUser(row);
    // A block ends the account's sessions at once; this keeps one that
    // slipped through (opened in the same instant) from working either.
    if (activeBlock(user, now)) return null;

    if ((epochMillis(row.session_last_seen_at) ?? Date.now()) <= now - SESSION_TOUCH_INTERVAL_MS) {
      void touchSession({ tokenHash, now, userAgent, resolveLocation }).catch((error: unknown) =>
        logger.warn({ evt: LOG_EVENTS.SESSION_TOUCH_FAILED, err: error }, 'failed to touch a session')
      );
    }

    return {
      session: {
        expiresAt: epochMillis(row.session_expires_at) ?? Date.now(),
        publicId: row.session_public_id,
        token,
        tokenHash
      },
      user
    };
  }

  // Best-effort sliding touch: extends the server-side TTL and refreshes what
  // the devices list shows. An empty location keeps the previous label, so a
  // missing GeoIP database does not erase what an earlier lookup found.
  async function touchSession({
    tokenHash,
    now,
    userAgent,
    resolveLocation
  }: {
    tokenHash: string;
    now: number;
    userAgent?: string | undefined;
    resolveLocation?: (() => unknown) | undefined;
  }): Promise<void> {
    let locationLabel = '';
    if (resolveLocation) {
      try {
        locationLabel = cleanLocationLabel(await resolveLocation());
      } catch (error) {
        logger.warn(
          { evt: LOG_EVENTS.GEOIP_UNAVAILABLE, reason: 'lookup_failed', err: error },
          'failed to resolve a session location'
        );
      }
    }
    const agent = cleanUserAgent(userAgent);
    await db
      .updateTable('sessions')
      .set((eb) => ({
        last_seen_at: toDate(now),
        expires_at: sql<Date>`GREATEST(expires_at, ${toDate(now + sessionTtlMs)})`,
        user_agent: agent ? agent : eb.ref('user_agent'),
        location_label: locationLabel ? locationLabel : eb.ref('location_label')
      }))
      .where('id', '=', tokenHash)
      .where('last_seen_at', '<=', toDate(now - SESSION_TOUCH_INTERVAL_MS))
      .execute();
    // A session that predates the marker (or a desktop login made while an
    // older release was live) is stamped on its next hourly touch. The guard
    // keeps the users row from being rewritten on every later touch.
    if (isDesktopAppUserAgent(userAgent)) {
      await db
        .updateTable('users as u')
        .from('sessions as s')
        .set({
          metadata: sql`jsonb_set(u.metadata, '{desktopAppSeenAt}', to_jsonb(${Math.trunc(Number(now) || Date.now())}::bigint), true)`
        })
        .where('s.id', '=', tokenHash)
        .whereRef('u.id', '=', 's.user_id')
        .where((eb) => eb.not(sql<boolean>`u.metadata ? 'desktopAppSeenAt'`))
        .execute();
    }
  }

  async function deleteSession(token: unknown): Promise<boolean> {
    if (typeof token !== 'string' || !token) return false;
    const result = await db.deleteFrom('sessions').where('id', '=', hashSessionToken(token)).executeTakeFirst();
    return result.numDeletedRows > 0n;
  }

  async function pruneSessions(now: number = Date.now()) {
    const result = await db.deleteFrom('sessions').where('expires_at', '<=', toDate(now)).executeTakeFirst();
    return Number(result.numDeletedRows);
  }

  async function listSessions({
    userId,
    currentTokenHash = '',
    now = Date.now()
  }: {
    userId: string;
    currentTokenHash?: string;
    now?: number;
  }) {
    const rows = await db
      .selectFrom('sessions')
      .select(['id', 'public_id', 'user_agent', 'location_label', 'last_seen_at'])
      .where('user_id', '=', userId)
      .where('expires_at', '>', toDate(now))
      .orderBy('last_seen_at', 'desc')
      .orderBy('created_at', 'desc')
      .execute();
    return rows.map((row) => ({
      id: row.public_id,
      current: Boolean(currentTokenHash) && row.id === currentTokenHash,
      ...describeUserAgent(row.user_agent),
      location: row.location_label || '',
      lastSeenAt: epochMillis(row.last_seen_at) ?? Date.now()
    }));
  }

  // Returns the token hash so the caller can close whatever that session still
  // holds open (sockets, voice); the hash itself never reaches a client.
  async function revokeSession({ userId, publicId }: { userId: string; publicId: unknown }) {
    if (typeof publicId !== 'string' || !isUuid(publicId)) return { status: 'not_found' as const, tokenHash: null };
    const rows = await db.transaction().execute(async (trx) => {
      // Before the session goes, in the order `register` locks: a browser registering now keeps its push.
      await lockUser(trx, 'id', userId);
      const ended = await trx
        .deleteFrom('sessions')
        .where('user_id', '=', userId)
        .where('public_id', '=', publicId.toLowerCase())
        .returning('id')
        .execute();
      if (ended.length > 0) await dropEndedSessionPushes(trx, userId);
      return ended;
    });
    return rows.length === 1 && rows[0]
      ? { status: 'revoked' as const, tokenHash: rows[0].id }
      : { status: 'not_found' as const, tokenHash: null };
  }

  async function revokeOtherSessions({
    userId,
    keepTokenHash
  }: {
    userId: string;
    keepTokenHash: unknown;
  }): Promise<{ tokenHashes: string[] }> {
    const rows = await db.transaction().execute(async (trx) => {
      await lockUser(trx, 'id', userId);
      const ended = await trx
        .deleteFrom('sessions')
        .where('user_id', '=', userId)
        .where('id', '<>', typeof keepTokenHash === 'string' ? keepTokenHash : '')
        .returning('id')
        .execute();
      await dropEndedSessionPushes(trx, userId);
      return ended;
    });
    return { tokenHashes: rows.map((row) => row.id) };
  }

  return {
    createSession,
    getSessionUser,
    touchSession,
    deleteSession,
    pruneSessions,
    listSessions,
    revokeSession,
    revokeOtherSessions
  };
}

export type SessionRepository = ReturnType<typeof createSessionRepository>;

export async function lockDesktopActivationSession(trx: DatabaseTransaction, sessionHash: string, now: Date) {
  // Use the account-then-session lock order and serialize against account deletion.
  const account = await trx
    .selectFrom('users')
    .selectAll()
    .where('id', '=', trx.selectFrom('sessions').select('user_id').where('id', '=', sessionHash))
    .where('deleted_at', 'is', null)
    .forUpdate()
    .executeTakeFirst();
  if (!account || activeBlock(storedUser(account), +now)) return null;

  const session = await trx
    .selectFrom('sessions')
    .select(['created_at', 'user_agent', 'desktop_activation_claimed'])
    .where('user_id', '=', account.id)
    .where('id', '=', sessionHash)
    .where('expires_at', '>', now)
    .where('created_at', '>=', new Date(+now - DESKTOP_ACTIVATION_SESSION_MS))
    .where('created_at', '<=', now)
    .forUpdate()
    .executeTakeFirst();
  if (!session || !isDesktopAppUserAgent(session.user_agent)) return null;
  return { accountId: account.id, createdAt: session.created_at, claimed: session.desktop_activation_claimed };
}

export async function markDesktopActivationClaimed(trx: DatabaseTransaction, sessionHash: string) {
  await trx.updateTable('sessions').set({ desktop_activation_claimed: true }).where('id', '=', sessionHash).execute();
}
