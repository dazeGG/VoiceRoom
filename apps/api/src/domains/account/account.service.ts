// Accounts: registration, sign-in and recovery (each opens a session), the
// signed-in devices list, sign-in alerts, recovery codes, notices and account
// deletion. Returns what happened; the routes own cookies, rate limits and
// how each outcome is spelled over HTTP.

import { requiresRAccess, rTestClosed, type RAccess } from '../r-beta/r-access.policy.ts';
import type { LoginAlert } from '@voiceroom/shared/contracts/account';
import type { AccountMessage } from '../../realtime/account-events.ts';
import type { PushPayload } from '../notifications/notification-dispatch.ts';
import type {
  AccountDeletionPreview,
  AccountSession,
  LoginAlert as LoginAlertView,
  RecoveryCodesStatus,
  SelfUser,
  WhatsNew
} from '@voiceroom/shared/contracts/account';
import type { Logger } from 'pino';
import {
  ACCOUNT_DELETION_GRACE_MS,
  formatRecoveryCode,
  isDeletedAccountLogin
} from '@voiceroom/shared/account-security';
import { isReservedName, isValidPassword } from '@voiceroom/shared/validation';
import { LOG_EVENTS } from '../../lib/log-events.ts';
import { activeBlock, hashSessionToken, selfUser, type StoredUser } from './user-records.ts';
import type { AccountDeletionRepository as DeletionRepository, AccountRestore } from './account-deletion.repository.ts';
import type { LoginEventRepository } from './login-event.repository.ts';
import type { RecoveryCodeRepository } from './recovery-code.repository.ts';
import { SessionIssuanceError, type CredentialProof } from './session-proof.ts';
import type { SessionRepository } from './session.repository.ts';
import type { UserRepository } from './user.repository.ts';

export type AccountUser = StoredUser;

export interface Device {
  userAgent: string;
  locationLabel: unknown;
}

// Distributes over a union so each status narrows on its own.
type Status<T extends string> = T extends string ? { status: T } : never;
type NotFound = Status<'not_found'>;

export type AccountUserStore = Pick<
  UserRepository,
  | 'createUser'
  | 'getUserById'
  | 'verifyCredentials'
  | 'updateDisplayName'
  | 'changePassword'
  | 'getAccountNotices'
  | 'snoozeRecoveryCodesReminder'
  | 'markWhatsNewSeen'
  | 'markAppPromptSeen'
  | 'hideFeedbackCard'
> &
  Partial<Pick<UserRepository, 'recordSignInGuest'>> &
  Pick<
    SessionRepository,
    'createSession' | 'deleteSession' | 'listSessions' | 'revokeSession' | 'revokeOtherSessions'
  > &
  Pick<RecoveryCodeRepository, 'getRecoveryCodesStatus' | 'generateRecoveryCodes' | 'recoverWithCode'> &
  Pick<LoginEventRepository, 'listPendingLoginAlerts' | 'resolveLoginAlert' | 'recordLogin'>;

export type AccountDeletionRepository = Pick<
  DeletionRepository,
  'isLoginReserved' | 'previewDeletion' | 'requestDeletion' | 'restoreAccount'
>;

export type LoginKind = 'register' | 'login' | 'recovery';

export interface AccountDeps {
  rAccess?: RAccess;
  users(): AccountUserStore;
  deletions(): AccountDeletionRepository | null;
  loginFailures: {
    reserve(key: string): { allowed: boolean; retryAfterSeconds?: number };
    reset(key: string): void;
  };
  /** Ends what the given sessions still hold open: sockets and voice seats. */
  endSessionConnections(input: { userId?: string | null; tokenHashes?: string[] | null }): Promise<void>;
  invalidateCalls?(userId: string): void;
  notifyUser(userId: string, event: AccountMessage): void;
  queuePush(userId: string, payload: PushPayload, options: { ignorePreferences: boolean }): Promise<unknown>;
  /** Refreshes the user's live room peers after a profile change. */
  refreshActiveProfile(user: AccountUser): void;
  broadcastProfileToFriends(user: AccountUser, log: Pick<Logger, 'error'> | undefined): Promise<void>;
  logger(): Pick<Logger, 'error'>;
}

export type { SelfUser };
export type OpenedSession = { status: 'signed_in'; token: string; user: SelfUser };
/** The answer to the right password on a blocked account: why, and until when (null: for good). */
export type Blocked = { status: 'blocked'; blockedUntil: number | null; blockReason: string };

function blockedAnswer(user: AccountUser): Blocked | null {
  const block = activeBlock(user);
  return block ? { status: 'blocked', blockedUntil: block.until, blockReason: block.reason } : null;
}

function describeLoginDevice(alert: LoginAlert): string {
  const device = [alert.client || 'Неизвестный браузер', alert.os].filter(Boolean).join(' · ');
  return alert.location ? `${device}, ${alert.location}` : device;
}

export function createAccountService(deps: AccountDeps) {
  // Creating a session can stamp per-account markers (the desktop app
  // marker), so the self view re-reads the row instead of reusing the user
  // loaded before.
  async function reloadSelf(user: AccountUser): Promise<SelfUser> {
    return selfUser((await deps.users().getUserById(user.id)) || user);
  }

  // Records a sign-in and, when it comes from an unfamiliar device or city,
  // asks the account's other devices right away and by push. A failure here
  // must not fail the sign-in itself.
  async function recordAndAnnounceLogin(
    userId: string,
    session: { publicId: string },
    device: Device,
    kind: LoginKind
  ): Promise<void> {
    try {
      const { alert } = await deps.users().recordLogin({
        userId,
        sessionPublicId: session.publicId,
        kind,
        userAgent: device.userAgent,
        locationLabel: device.locationLabel
      });
      if (!alert) return;
      deps.notifyUser(userId, { type: 'account.login.new', alert });
      void deps.queuePush(
        userId,
        {
          type: 'account.login',
          title: kind === 'recovery' ? 'Вход по коду восстановления' : 'Новый вход в аккаунт',
          body: `${describeLoginDevice(alert)}. Если это были не вы, откройте VoiceRoom.`,
          copy: {
            title: { key: kind === 'recovery' ? 'recoveryTitle' : 'loginTitle' },
            body: {
              key: 'loginBody',
              args: { device: [alert.client || 'VoiceRoom', alert.os, alert.location].filter(Boolean).join(' · ') }
            }
          },
          tag: `login-alert:${alert.id}`,
          dedupeKey: `login-alert:${alert.id}`,
          url: '/'
        },
        { ignorePreferences: true }
      );
    } catch (error) {
      deps
        .logger()
        .error({ evt: LOG_EVENTS.AUTH_SIGN_IN_RECORD_FAILED, userId, kind, err: error }, 'failed to record a sign-in');
    }
  }

  async function openSession(
    user: AccountUser,
    device: () => Promise<Device>,
    kind: LoginKind,
    credentialProof: CredentialProof = { userId: user.id, passwordHash: user.passwordHash }
  ): Promise<
    | OpenedSession
    | Blocked
    | Status<'invalid_credentials'>
    | { status: 'deletion_pending'; deletionScheduledFor: number }
  > {
    try {
      const where = await device();
      const session = await deps.users().createSession({ credentialProof, ...where });
      await recordAndAnnounceLogin(user.id, session, where, kind);
      return { status: 'signed_in', token: session.token, user: await reloadSelf(user) };
    } catch (error) {
      if (!(error instanceof SessionIssuanceError)) throw error;
      const refusal = error.refusal;
      return refusal.status === 'deletion_pending'
        ? { status: 'deletion_pending', deletionScheduledFor: refusal.deletionRequestedAt + ACCOUNT_DELETION_GRACE_MS }
        : refusal;
    }
  }

  async function register(input: {
    login: string;
    displayName: string;
    password: string;
    passwordConfirm: string;
    userAgent?: string | undefined;
    guestId?: string;
    device: () => Promise<Device>;
  }): Promise<
    | (OpenedSession & { guestIdClaimed?: boolean })
    | Status<
        | 'invalid_login'
        | 'invalid_password'
        | 'password_mismatch'
        | 'login_taken'
        | 'reserved_name'
        | 'invalid_credentials'
      >
  > {
    if (requiresRAccess(deps.rAccess ?? 'open', input.userAgent)) throw rTestClosed();
    if (!input.login) return { status: 'invalid_login' };
    // Only the official account carries the service's name, and it is never a new one.
    if (isReservedName(input.login) || isReservedName(input.displayName)) return { status: 'reserved_name' };
    if (!isValidPassword(input.password)) return { status: 'invalid_password' };
    if (input.password !== input.passwordConfirm) return { status: 'password_mismatch' };
    // A deleted account's login stays taken, so nobody can pose as that person.
    if (isDeletedAccountLogin(input.login) || (await deps.deletions()?.isLoginReserved(input.login)))
      return { status: 'login_taken' };
    const created = await deps.users().createUser({
      login: input.login,
      displayName: input.displayName,
      password: input.password,
      metricsGuestId: input.guestId ?? ''
    });
    if (created.status === 'login_taken') return { status: 'login_taken' };
    const opened = await openSession(created.user, input.device, 'register');
    return opened.status === 'signed_in'
      ? { ...opened, ...(created.guestIdClaimed && { guestIdClaimed: true }) }
      : { status: 'invalid_credentials' };
  }

  async function login(input: {
    login: string;
    guestId?: string;
    password: string;
    device: () => Promise<Device>;
  }): Promise<
    | OpenedSession
    | Status<'invalid_credentials'>
    | Blocked
    | { status: 'throttled'; retryAfterSeconds: number }
    | { status: 'deletion_pending'; deletionScheduledFor: number }
  > {
    if (!input.login || !input.password) return { status: 'invalid_credentials' };
    // The per-IP limit does nothing against credential stuffing from many
    // addresses; this caps failed guesses per login regardless of source. It
    // is keyed by the submitted login, existing or not, so it reveals nothing.
    const accountRate = deps.loginFailures.reserve(input.login);
    if (!accountRate.allowed) return { status: 'throttled', retryAfterSeconds: accountRate.retryAfterSeconds ?? 0 };
    const user = await deps.users().verifyCredentials(input.login, input.password);
    if (!user) return { status: 'invalid_credentials' };
    deps.loginFailures.reset(input.login);
    // A block is told only to whoever knows the password. It comes before a
    // pending deletion: an administrator's deletion blocks too, and offers no restore.
    const blocked = blockedAnswer(user);
    if (blocked) return blocked;
    // The right password on an account waiting to be deleted offers a restore.
    if (user.deletionRequestedAt)
      return { status: 'deletion_pending', deletionScheduledFor: user.deletionRequestedAt + ACCOUNT_DELETION_GRACE_MS };
    const opened = await openSession(user, input.device, 'login');
    if (opened.status === 'signed_in' && input.guestId) {
      void deps
        .users()
        .recordSignInGuest?.(input.guestId, user.id)
        .catch(() => {});
    }
    return opened;
  }

  async function logout(token: string): Promise<void> {
    if (!token) return;
    await deps.users().deleteSession(token);
    await deps.endSessionConnections({ tokenHashes: [hashSessionToken(token)] });
  }

  async function updateProfile(
    userId: string,
    displayName: string,
    log?: Pick<Logger, 'error'>
  ): Promise<{ status: 'updated'; user: SelfUser } | Status<'reserved_name'> | NotFound> {
    if (isReservedName(displayName)) {
      const current = await deps.users().getUserById(userId);
      if (!current) return { status: 'not_found' };
      if (current.badge !== 'official') return { status: 'reserved_name' };
    }
    const user = await deps.users().updateDisplayName({ userId, displayName });
    if (!user) return { status: 'not_found' };
    deps.refreshActiveProfile(user);
    await deps.broadcastProfileToFriends(user, log);
    return { status: 'updated', user: selfUser(user) };
  }

  // Every session of the account ends, this one included: the new password
  // is the new proof of who is signed in.
  async function changePassword(
    userId: string,
    currentPassword: string,
    newPassword: string
  ): Promise<Status<'changed' | 'invalid_password' | 'invalid_new_password'> | NotFound> {
    if (!isValidPassword(newPassword)) return { status: 'invalid_new_password' };
    const result = await deps.users().changePassword({ userId, currentPassword, newPassword });
    if (result.status === 'not_found') return { status: 'not_found' };
    if (result.status === 'invalid_password') return { status: 'invalid_password' };
    await deps.endSessionConnections({ userId });
    return { status: 'changed' };
  }

  async function security(userId: string) {
    const [recoveryCodes, notices] = await Promise.all([
      deps.users().getRecoveryCodesStatus(userId),
      deps.users().getAccountNotices(userId)
    ]);
    return { recoveryCodes, recoveryCodesReminder: { snoozedUntil: notices.recoveryCodesReminderSnoozedUntil } };
  }

  async function snoozeRecoveryCodesReminder(
    userId: string
  ): Promise<{ status: 'snoozed'; snoozedUntil: number | null } | NotFound> {
    const result = await deps.users().snoozeRecoveryCodesReminder({ userId });
    return result.status === 'snoozed'
      ? { status: 'snoozed', snoozedUntil: result.snoozedUntil }
      : { status: 'not_found' };
  }

  async function whatsNew(userId: string): Promise<WhatsNew> {
    const notices = await deps.users().getAccountNotices(userId);
    return { lastSeen: notices.whatsNewSeen };
  }

  async function markWhatsNewSeen(
    userId: string,
    release?: string
  ): Promise<{ status: 'seen'; whatsNew: WhatsNew } | NotFound> {
    const result = await deps.users().markWhatsNewSeen({ userId, release });
    if (result.status !== 'seen') return { status: 'not_found' };
    return { status: 'seen', whatsNew: { lastSeen: result.whatsNewSeen } };
  }

  async function markAppPromptSeen(userId: string): Promise<Status<'seen'> | NotFound> {
    const result = await deps.users().markAppPromptSeen({ userId });
    return result.status === 'seen' ? { status: 'seen' } : { status: 'not_found' };
  }

  async function hideFeedbackCard(userId: string): Promise<Status<'hidden'> | NotFound> {
    const result = await deps.users().hideFeedbackCard({ userId });
    return result.status === 'hidden' ? { status: 'hidden' } : { status: 'not_found' };
  }

  async function loginAlerts(userId: string, currentSessionPublicId: string): Promise<LoginAlertView[]> {
    return deps.users().listPendingLoginAlerts({ userId, excludeSessionPublicId: currentSessionPublicId });
  }

  // Denying a sign-in ends that session; either answer closes the same
  // question on every other device of the account.
  async function resolveLoginAlert(
    userId: string,
    currentSessionPublicId: string,
    alertId: string,
    resolution: 'confirmed' | 'denied'
  ): Promise<
    | { status: 'resolved'; resolution: 'confirmed' }
    | { status: 'resolved'; resolution: 'denied'; sessionEnded: boolean; recoveryCodes: RecoveryCodesStatus }
    | NotFound
  > {
    const result = await deps.users().resolveLoginAlert({ userId, alertId, resolution, currentSessionPublicId });
    if (result.status !== 'resolved') return { status: 'not_found' };
    if (result.revokedTokenHash) await deps.endSessionConnections({ userId, tokenHashes: [result.revokedTokenHash] });
    deps.notifyUser(userId, { type: 'account.login.resolved', alertId: String(alertId).toLowerCase(), resolution });
    if (resolution === 'confirmed') return { status: 'resolved', resolution };
    return {
      status: 'resolved',
      resolution,
      sessionEnded: Boolean(result.revokedTokenHash),
      recoveryCodes: await deps.users().getRecoveryCodesStatus(userId)
    };
  }

  async function listSessions(userId: string, currentTokenHash: string): Promise<AccountSession[]> {
    return deps.users().listSessions({ userId, currentTokenHash });
  }

  async function revokeSession(
    userId: string,
    currentSessionPublicId: string,
    sessionId: unknown
  ): Promise<Status<'revoked' | 'current_session'> | NotFound> {
    const publicId = typeof sessionId === 'string' ? sessionId.toLowerCase() : '';
    if (publicId && publicId === String(currentSessionPublicId).toLowerCase()) return { status: 'current_session' };
    const result = await deps.users().revokeSession({ userId, publicId });
    if (result.status !== 'revoked') return { status: 'not_found' };
    await deps.endSessionConnections({ userId, tokenHashes: [result.tokenHash] });
    return { status: 'revoked' };
  }

  async function revokeOtherSessions(userId: string, keepTokenHash: string): Promise<number> {
    const result = await deps.users().revokeOtherSessions({ userId, keepTokenHash });
    await deps.endSessionConnections({ userId, tokenHashes: result.tokenHashes });
    return result.tokenHashes.length;
  }

  async function generateRecoveryCodes(
    userId: string,
    currentPassword: string
  ): Promise<
    { status: 'generated'; codes: string[]; recoveryCodes: RecoveryCodesStatus } | Status<'invalid_password'> | NotFound
  > {
    const result = await deps.users().generateRecoveryCodes({ userId, currentPassword });
    if (result.status === 'not_found') return { status: 'not_found' };
    if (result.status === 'invalid_password') return { status: 'invalid_password' };
    const { codes } = result;
    return {
      status: 'generated',
      codes: codes.map((code) => formatRecoveryCode(code)),
      recoveryCodes: { remaining: codes.length, generatedAt: result.generatedAt ?? null }
    };
  }

  // A recovery code replaces the password and ends every other session.
  async function recover(input: {
    login: string;
    code: unknown;
    newPassword: string;
    userAgent?: string | undefined;
    device: () => Promise<Device>;
  }): Promise<(OpenedSession & { remaining: number }) | Blocked | Status<'invalid_new_password' | 'invalid_code'>> {
    if (!isValidPassword(input.newPassword)) return { status: 'invalid_new_password' };
    const result = await deps.users().recoverWithCode({
      login: input.login,
      code: input.code,
      newPassword: input.newPassword,
      userAgent: input.userAgent
    });
    if (result.status !== 'recovered') return { status: 'invalid_code' };
    const { user } = result;
    await deps.endSessionConnections({ userId: user.id });
    // The code proves the account is theirs, not that it may be used again.
    const blocked = blockedAnswer(user);
    if (blocked) return blocked;
    const opened = await openSession(user, input.device, 'recovery');
    if (opened.status === 'blocked') return opened;
    if (opened.status !== 'signed_in') return { status: 'invalid_code' };
    return { ...opened, remaining: result.remaining ?? 0 };
  }

  async function deletionPreview(
    userId: string
  ): Promise<{ status: 'preview'; preview: AccountDeletionPreview } | Status<'unavailable'>> {
    const repository = deps.deletions();
    if (!repository) return { status: 'unavailable' };
    return { status: 'preview', preview: await repository.previewDeletion({ userId }) };
  }

  // The account is hidden at once and deleted after the grace period; every
  // session ends and friends see the anonymous name from now on.
  async function requestDeletion(
    userId: string,
    currentPassword: string,
    log?: Pick<Logger, 'error'>
  ): Promise<
    | { status: 'scheduled'; deletionScheduledFor: number }
    | { status: 'already_requested'; deletionScheduledFor: number }
    | Status<'invalid_password' | 'unavailable'>
    | NotFound
  > {
    const repository = deps.deletions();
    if (!repository) return { status: 'unavailable' };
    const result = await repository.requestDeletion({ userId, currentPassword });
    if (result.status === 'invalid_password') return { status: 'invalid_password' };
    if (result.status === 'not_found') return { status: 'not_found' };
    if (result.status === 'already_requested')
      return { status: 'already_requested', deletionScheduledFor: result.scheduledFor };
    deps.invalidateCalls?.(userId);
    await deps.endSessionConnections({ userId });
    const hidden = await deps.users().getUserById(userId);
    if (hidden) await deps.broadcastProfileToFriends(hidden, log);
    return { status: 'scheduled', deletionScheduledFor: result.scheduledFor };
  }

  async function restore(
    input: { login: string; password: string; userAgent?: string | undefined; device: () => Promise<Device> },
    log?: Pick<Logger, 'error'>
  ): Promise<OpenedSession | Blocked | Status<'expired' | 'invalid_credentials'>> {
    // The routes answer 503 before calling this when deletion is unavailable.
    const repository = deps.deletions();
    const result: AccountRestore =
      repository && input.login && input.password
        ? await repository.restoreAccount({ login: input.login, password: input.password, userAgent: input.userAgent })
        : { status: 'invalid', userId: null };
    if (result.status === 'expired') return { status: 'expired' };
    if (result.status === 'blocked')
      return { status: 'blocked', blockedUntil: result.blockedUntil, blockReason: result.blockReason };
    if (result.status !== 'restored') return { status: 'invalid_credentials' };
    const user = await deps.users().getUserById(result.userId);
    if (!user) return { status: 'invalid_credentials' };
    const opened = await openSession(user, input.device, 'login', {
      userId: result.userId,
      passwordHash: result.passwordHash
    });
    await deps.broadcastProfileToFriends(user, log);
    return opened.status === 'deletion_pending' ? { status: 'invalid_credentials' } : opened;
  }

  return {
    register,
    login,
    logout,
    updateProfile,
    changePassword,
    security,
    snoozeRecoveryCodesReminder,
    whatsNew,
    markWhatsNewSeen,
    markAppPromptSeen,
    hideFeedbackCard,
    loginAlerts,
    resolveLoginAlert,
    listSessions,
    revokeSession,
    revokeOtherSessions,
    generateRecoveryCodes,
    recover,
    deletionPreview,
    requestDeletion,
    restore,
    deletionAvailable: () => Boolean(deps.deletions())
  };
}

export type AccountService = ReturnType<typeof createAccountService>;
