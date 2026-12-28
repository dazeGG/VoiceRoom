// Accounts: sign-up, sign-in credentials, profile and avatar, password
// changes, and the one-off notices an account has seen.

import crypto from 'node:crypto';
import { sql } from 'kysely';
import type pg from 'pg';
import type { StoredUser, UserStoreLogger } from './user-records.ts';
import { boundConversionSql, captureRegistration, recordWeakLink } from '../admin/metrics-conversion.repository.ts';
import { tryMetricsCapture } from '../admin/metrics-capture.policy.ts';
import { createLogger } from '../../lib/logger.ts';
import type { Json } from '../../platform/db/schema.ts';
import { kyselyOn, type Database } from '../../platform/db/kysely.ts';
import { codeOf } from '../../platform/error-code.ts';
import { hashPassword, verifyPassword } from '../../lib/password.ts';
import { cleanAvatarColorKey } from '@voiceroom/shared/validation';
import {
  RECOVERY_CODES_REMINDER_SNOOZE_MS,
  hasUnseenWhatsNew,
  normalizeReleaseVersion
} from '@voiceroom/shared/account-security';
import { toDate } from '../../platform/epoch-millis.ts';
import { UNIQUE_VIOLATION, mapUser, randomAvatarColorKey, storedUser } from './user-records.ts';

export const usedR = sql<boolean>`metadata ? 'rClientUsed'`;

export async function recordRUse(db: Database, userId: string): Promise<void> {
  await db
    .updateTable('users')
    .set({ metadata: sql<Json>`metadata || '{"rClientUsed":true}'::jsonb` })
    .where('id', '=', userId)
    .where((eb) => eb.not(usedR))
    .execute();
}

// Every way of replacing a password ends the same: the old credential stops
// working everywhere, so all sessions, push subscriptions and recovery codes go
// with it. Whoever knew the old password could have issued those codes.
export async function replacePassword(
  trx: Database,
  { userId, newPassword, now }: { userId: string; newPassword: string; now: number }
): Promise<void> {
  const passwordHash = await hashPassword(newPassword);
  await trx
    .updateTable('users')
    .set({ password_hash: passwordHash, updated_at: toDate(now) })
    .where('id', '=', userId)
    .execute();
  await trx.deleteFrom('sessions').where('user_id', '=', userId).execute();
  await trx.deleteFrom('push_subscriptions').where('user_id', '=', userId).execute();
  const codes = await trx.deleteFrom('account_recovery_codes').where('user_id', '=', userId).executeTakeFirst();
  if (codes.numDeletedRows > 0n) {
    // The account is without codes again: an earlier «later» must not hide the lobby reminder about it.
    await trx
      .updateTable('users')
      .set({ metadata: sql`metadata - 'recoveryCodesReminderSnoozedUntil'` })
      .where('id', '=', userId)
      .execute();
  }
}

export function lockUser(trx: Database, column: 'id' | 'login', value: string) {
  return trx.selectFrom('users').selectAll().where(column, '=', value).forUpdate().executeTakeFirst();
}

export function createUserRepository({
  pool,
  logger = createLogger({ name: 'api' })
}: {
  pool: pg.Pool;
  logger?: UserStoreLogger | undefined;
}) {
  const db = kyselyOn(pool);
  async function recordSignInGuest(guestId: string, accountId: string) {
    const release = tryMetricsCapture();
    if (!release) return;
    try {
      await recordWeakLink(db, guestId, accountId, new Date());
    } catch {
      logger.warn('could not record guest sign-in metrics');
    } finally {
      release();
    }
  }
  const whatsNewSeenColumn = sql<string | null>`metadata->>'whatsNewSeen'`.as('whats_new_seen');

  async function createUser({
    login,
    avatarColorKey = '',
    displayName = '',
    password,
    now = Date.now(),
    metricsGuestId
  }: {
    login: string;
    avatarColorKey?: string;
    displayName?: string;
    password: string;
    now?: number;
    metricsGuestId?: string;
  }): Promise<
    { status: 'created'; user: StoredUser; guestIdClaimed?: boolean } | { status: 'login_taken'; user: null }
  > {
    if (!login) throw new Error('Login is required');
    const passwordHash = await hashPassword(password);
    const id = crypto.randomUUID();
    const assignedAvatarColorKey = cleanAvatarColorKey(avatarColorKey) || randomAvatarColorKey();

    const trx = await db.startTransaction().execute();
    try {
      const row = await trx
        .insertInto('users')
        .values({
          id,
          login,
          display_name: displayName,
          password_hash: passwordHash,
          avatar_color_key: assignedAvatarColorKey,
          created_at: toDate(now),
          updated_at: toDate(now)
        })
        .returningAll()
        .executeTakeFirstOrThrow();
      let guestIdClaimed = false;
      if (metricsGuestId !== undefined) {
        const capture = await trx.savepoint('registration_metrics').execute();
        try {
          await boundConversionSql(capture);
          guestIdClaimed = await captureRegistration(capture, id, metricsGuestId, row.created_at);
          // Releasing a savepoint preserves its settings. Restore the caller's
          // defaults before committing the account.
          await sql`SET LOCAL statement_timeout TO DEFAULT`.execute(capture);
          await sql`SET LOCAL lock_timeout TO DEFAULT`.execute(capture);
          await capture.releaseSavepoint('registration_metrics').execute();
        } catch {
          guestIdClaimed = false;
          await capture.rollbackToSavepoint('registration_metrics').execute();
          logger.warn('could not capture registration conversion');
        }
      }
      await trx.commit().execute();
      return { status: 'created' as const, user: storedUser(row), guestIdClaimed };
    } catch (error) {
      await trx.rollback().execute();
      if (codeOf(error) === UNIQUE_VIOLATION) {
        return { status: 'login_taken' as const, user: null };
      }
      throw error;
    }
  }

  async function getUserByLogin(login: string) {
    return mapUser(await db.selectFrom('users').selectAll().where('login', '=', login).executeTakeFirst());
  }

  async function getUserById(id: string) {
    return mapUser(await db.selectFrom('users').selectAll().where('id', '=', id).executeTakeFirst());
  }

  // Rename: the display name is the only mutable identity field. An empty value
  // is allowed (the room then falls back to the login). Returns the updated
  // public-shaped user, or null when the account no longer exists.
  async function updateDisplayName({
    userId,
    displayName = '',
    now = Date.now()
  }: {
    userId: string;
    displayName?: string;
    now?: number;
  }) {
    const row = await db
      .updateTable('users')
      .set({ display_name: displayName, updated_at: toDate(now) })
      .where('id', '=', userId)
      .returningAll()
      .executeTakeFirst();
    return mapUser(row);
  }

  function setAvatar(q: Database, userId: string, avatarKey: string | null, avatarAccent: string | null, now: number) {
    return q
      .updateTable('users')
      .set({ avatar_key: avatarKey || null, avatar_accent: avatarAccent || null, updated_at: toDate(now) })
      .where('id', '=', userId)
      .returningAll()
      .executeTakeFirst();
  }

  async function updateAvatar({
    userId,
    avatarKey = null,
    avatarAccent = null,
    now = Date.now()
  }: {
    userId: string;
    avatarKey?: string | null;
    avatarAccent?: string | null;
    now?: number;
  }) {
    return mapUser(await setAvatar(db, userId, avatarKey, avatarAccent, now));
  }

  async function swapAvatar({
    userId,
    avatarKey = null,
    avatarAccent = null,
    now = Date.now()
  }: {
    userId: string;
    avatarKey?: string | null;
    avatarAccent?: string | null;
    now?: number;
  }) {
    return db.transaction().execute(async (trx) => {
      const current = await trx
        .selectFrom('users')
        .select('avatar_key')
        .where('id', '=', userId)
        .forUpdate()
        .executeTakeFirst();
      if (!current) return { previousAvatarKey: null, user: null };
      const row = await setAvatar(trx, userId, avatarKey, avatarAccent, now);
      return { previousAvatarKey: current.avatar_key || null, user: mapUser(row) };
    });
  }

  async function listAvatarKeys(): Promise<string[]> {
    // An account waiting to be deleted keeps its avatar aside for a restore, so
    // avatar reconciliation must not treat that file as unused.
    const keptForRestore = sql<string | null>`metadata->'deletedProfile'->>'avatarKey'`;
    const rows = await db
      .selectFrom('users')
      .select('avatar_key')
      .where('avatar_key', 'is not', null)
      .union(db.selectFrom('users').select(keptForRestore.as('avatar_key')).where(keptForRestore, 'is not', null))
      .execute();
    return rows.map((row) => row.avatar_key).filter((key): key is string => Boolean(key));
  }

  // Password change always re-verifies the current password first so a leaked
  // session alone can't rotate the credential. Status mirrors the createUser
  // shape so the route layer can branch without inspecting errors.
  async function changePassword({
    userId,
    currentPassword,
    newPassword,
    now = Date.now()
  }: {
    userId: string;
    currentPassword: string;
    newPassword: string;
    now?: number;
  }) {
    return db.transaction().execute(async (trx) => {
      const user = mapUser(await lockUser(trx, 'id', userId));
      if (!user) return { status: 'not_found' as const };

      const ok = await verifyPassword(currentPassword, user.passwordHash);
      if (!ok) return { status: 'invalid_password' as const };

      await replacePassword(trx, { userId, newPassword, now });
      return { status: 'updated' as const };
    });
  }

  async function verifyCredentials(login: string, password: string) {
    const user = await getUserByLogin(login);
    if (!user) {
      // Spend a comparable amount of time so a missing login isn't observably
      // faster than a wrong password.
      await verifyPassword(password, 'scrypt$16384$8$1$AAAAAAAAAAAAAAAAAAAAAA==$AAAAAAAAAAAAAAAAAAAAAA==');
      return null;
    }
    const ok = await verifyPassword(password, user.passwordHash);
    return ok ? user : null;
  }

  // The first sign-in from the desktop app is remembered on the account.

  // Per-account state of the nudges the lobby shows: the last "what's new"
  // announcement seen and how long the recovery codes reminder stays hidden.
  async function getAccountNotices(userId: string) {
    const row = await db
      .selectFrom('users')
      .select([whatsNewSeenColumn, sql`metadata->'recoveryCodesReminderSnoozedUntil'`.as('reminder_snoozed_until')])
      .where('id', '=', userId)
      .executeTakeFirst();
    const snoozedUntil = Number(row?.reminder_snoozed_until);
    return {
      whatsNewSeen: normalizeReleaseVersion(row?.whats_new_seen) || null,
      recoveryCodesReminderSnoozedUntil: Number.isSafeInteger(snoozedUntil) && snoozedUntil > 0 ? snoozedUntil : null
    };
  }

  async function markWhatsNewSeen({
    userId,
    release,
    now = Date.now()
  }: {
    userId: string;
    release?: string | undefined;
    now?: number;
  }) {
    async function record(query: Database) {
      const user = query.selectFrom('users').select(whatsNewSeenColumn).where('id', '=', userId);
      // Compare under the row lock so concurrent tabs cannot move the acknowledgement back.
      const row = await (release === undefined ? user : user.forUpdate()).executeTakeFirst();
      if (!row) return { status: 'not_found' as const, whatsNewSeen: null };

      const lastSeen = normalizeReleaseVersion(row.whats_new_seen) || null;
      if (release === undefined || !hasUnseenWhatsNew(lastSeen, release)) {
        return { status: 'seen' as const, whatsNewSeen: lastSeen };
      }
      await query
        .updateTable('users')
        .set({
          metadata: sql`jsonb_set(metadata, '{whatsNewSeen}', to_jsonb(${release}::text), true)`,
          updated_at: toDate(now)
        })
        .where('id', '=', userId)
        .execute();
      return { status: 'seen' as const, whatsNewSeen: release };
    }

    return release === undefined ? record(db) : db.transaction().execute(record);
  }

  // The one-time post-registration app prompt: the first time it is shown or
  // dismissed wins, so repeated calls from several tabs keep that moment.
  async function markAppPromptSeen({ userId, now = Date.now() }: { userId: string; now?: number }) {
    const seenAtMs = Math.trunc(Number(now) || Date.now());
    const rows = await db
      .updateTable('users')
      .set({
        metadata: sql`CASE
          WHEN metadata ? 'appPromptSeenAt' THEN metadata
          ELSE jsonb_set(metadata, '{appPromptSeenAt}', to_jsonb(${seenAtMs}::bigint), true)
        END`
      })
      .where('id', '=', userId)
      .returning(sql`metadata->'appPromptSeenAt'`.as('seen_at'))
      .execute();
    const seenAt = Number(rows[0]?.seen_at);
    return rows.length === 1
      ? { status: 'seen' as const, appPromptSeenAt: Number.isSafeInteger(seenAt) ? seenAt : null }
      : { status: 'not_found' as const, appPromptSeenAt: null };
  }

  // The sidebar card inviting the account to write to the developer: hidden once, for good, on every device.
  async function hideFeedbackCard({ userId, now = Date.now() }: { userId: string; now?: number }) {
    const hiddenAtMs = Math.trunc(Number(now) || Date.now());
    const rows = await db
      .updateTable('users')
      .set({
        metadata: sql`CASE
          WHEN metadata ? 'feedbackCardHiddenAt' THEN metadata
          ELSE jsonb_set(metadata, '{feedbackCardHiddenAt}', to_jsonb(${hiddenAtMs}::bigint), true)
        END`
      })
      .where('id', '=', userId)
      .returning('id')
      .execute();
    return rows.length === 1 ? { status: 'hidden' as const } : { status: 'not_found' as const };
  }

  async function snoozeRecoveryCodesReminder({ userId, now = Date.now() }: { userId: string; now?: number }) {
    const snoozedUntil = now + RECOVERY_CODES_REMINDER_SNOOZE_MS;
    const result = await db
      .updateTable('users')
      .set({
        metadata: sql`jsonb_set(metadata, '{recoveryCodesReminderSnoozedUntil}', to_jsonb(${snoozedUntil}::bigint), true)`,
        updated_at: toDate(now)
      })
      .where('id', '=', userId)
      .executeTakeFirst();
    return result.numUpdatedRows === 1n
      ? { status: 'snoozed' as const, snoozedUntil }
      : { status: 'not_found' as const, snoozedUntil: null };
  }

  return {
    createUser,
    recordSignInGuest,
    getUserByLogin,
    getUserById,
    updateDisplayName,
    updateAvatar,
    swapAvatar,
    listAvatarKeys,
    changePassword,
    verifyCredentials,
    getAccountNotices,
    markWhatsNewSeen,
    markAppPromptSeen,
    hideFeedbackCard,
    snoozeRecoveryCodesReminder
  };
}

export type UserRepository = ReturnType<typeof createUserRepository>;
