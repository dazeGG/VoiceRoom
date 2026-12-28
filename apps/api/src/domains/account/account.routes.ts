// /api/auth/*: registration, sign-in, sign-out and recovery (the routes that
// set or clear the session cookie), and the signed-in account's own settings:
// profile, password, recovery codes, devices, sign-in alerts, notices and
// deletion. Texts are the ones the web client shows.

import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import {
  AccountFailure,
  AlertIdParams,
  AppPromptSeen,
  FeedbackCardHidden,
  CredentialsBody,
  CurrentPasswordBody,
  DeletionPreview,
  DeletionScheduled,
  LoginAlertResolved,
  LoginAlerts,
  Me,
  PasswordBody,
  ProfileBody,
  RecoverBody,
  Recovered,
  RecoveryCodesGenerated,
  RegisterBody,
  Registered,
  LoginBody,
  ReminderSnoozed,
  Security,
  SessionIdParams,
  Sessions,
  SessionsRevoked,
  SignedIn,
  type SelfUser,
  WhatsNewAnswer,
  WhatsNewSeenBody
} from '@voiceroom/shared/contracts/account';
import { Done } from '@voiceroom/shared/contracts/http';
import { parseAndroidAppVersion } from '@voiceroom/shared/client-version';
import { cleanDisplayName, normalizeGuestId, normalizeLogin } from '@voiceroom/shared/validation';
import { Value } from 'typebox/value';
import type { ApiContext, ResolvedSession, SessionRecord, SessionUser } from '../../app/context.ts';
import { isOfficialAccount } from '@voiceroom/shared/official-account';
import { selfUser } from './user-records.ts';
import { failure, optionalJsonBody } from '../../platform/http/http-kit.ts';
import type { AccountService, Blocked, Device, OpenedSession } from './account.service.ts';
import type { RateCheck } from '../../lib/rate-limit.ts';

const answers = <Success>(success: Success) => ({ 200: success, '4xx': AccountFailure, 503: AccountFailure });

const SIGN_IN_REQUIRED = failure('Требуется вход', { code: 'authentication_required' });
const TOO_MANY_ATTEMPTS = failure('Слишком много попыток, попробуйте позже', { code: 'rate_limited' });
const ACCOUNT_NOT_FOUND = failure('Аккаунт не найден', { code: 'account_not_found' });
const SHORT_PASSWORD = failure('Пароль должен быть не короче 8 символов', { code: 'password_too_short' });
const WRONG_CREDENTIALS = failure('Неверный логин или пароль', { code: 'invalid_credentials' });
const WRONG_PASSWORD = failure('Неверный пароль', { code: 'wrong_password' });
const OFFICIAL_ACCOUNT = failure('Это служебный аккаунт VoiceRoom', { code: 'official_account' });
const RESERVED_NAME = failure('Это имя зарезервировано за VoiceRoom', { code: 'reserved_name' });
const DELETION_UNAVAILABLE = failure('Удаление аккаунта сейчас недоступно', { code: 'account_deletion_unavailable' });

export interface AccountRoutesDeps {
  account: AccountService;
  nativeVoiceCapability(accountId: string): NonNullable<SelfUser['nativeVoice']>;
  limiter: RateCheck;
  /** The session cookie that signs a browser in for the session's lifetime. */
  sessionCookie(token: string): string;
  clearedSessionCookie(): string;
  sessionToken(req: FastifyRequest['raw']): string;
  device(req: FastifyRequest['raw']): Promise<Device>;
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

type Account = { user: SessionUser; session: SessionRecord };

export function registerAccountRoutes(root: FastifyInstance, ctx: ApiContext, deps: AccountRoutesDeps): void {
  const app = root.withTypeProvider<TypeBoxTypeProvider>();
  const { account } = deps;

  function tooMany(reply: FastifyReply, retryAfterSeconds: number | undefined) {
    return reply.code(429).header('Retry-After', String(retryAfterSeconds)).send(TOO_MANY_ATTEMPTS);
  }

  /** Checks a rate limit bucket; answers 429 itself and returns false when spent. */
  function withinLimit(reply: FastifyReply, key: string): boolean {
    const rate = deps.limiter.check(key);
    if (!rate.allowed) tooMany(reply, rate.retryAfterSeconds);
    return rate.allowed;
  }

  async function signedIn(request: FastifyRequest, reply: FastifyReply): Promise<Account | null> {
    const resolved: ResolvedSession | null = await ctx.resolveSession(request.raw);
    if (resolved?.user && resolved.session) return { user: resolved.user, session: resolved.session };
    reply.code(401).send(SIGN_IN_REQUIRED);
    return null;
  }

  // The official account has no password, recovery codes or sessions of its
  // own to manage; a session row for it can only have been planted by hand.
  async function signedInPerson(request: FastifyRequest, reply: FastifyReply): Promise<Account | null> {
    const me = await signedIn(request, reply);
    if (!me || !isOfficialAccount(me.user)) return me;
    reply.code(403).send(OFFICIAL_ACCOUNT);
    return null;
  }

  function withNativeVoice(user: SelfUser): SelfUser {
    return { ...user, nativeVoice: deps.nativeVoiceCapability(user.id) };
  }

  function openSession(
    reply: FastifyReply,
    status: 200 | 201,
    opened: OpenedSession,
    extra: Record<string, unknown> = {}
  ) {
    return reply
      .code(status)
      .header('Set-Cookie', deps.sessionCookie(opened.token))
      .send({ ok: true as const, user: withNativeVoice(opened.user), ...extra });
  }

  const device = (request: FastifyRequest) => () => deps.device(request.raw);

  // The right password on a blocked account: it is told why and until when.
  function blocked(reply: FastifyReply, result: Blocked) {
    return reply.code(403).send({
      ...failure('Аккаунт заблокирован', { code: 'account_blocked' }),
      blockedUntil: result.blockedUntil,
      blockReason: result.blockReason
    });
  }

  // --- sign-in and recovery ---------------------------------------------------

  app.post(
    '/api/auth/register',
    {
      preValidation: optionalJsonBody,
      schema: {
        body: RegisterBody,
        response: { ...answers(SignedIn), 201: Registered }
      }
    },
    async (request, reply) => {
      if (!withinLimit(reply, `register:${ctx.clientIp(request.raw)}`)) return reply;
      const { body } = request;
      const password = text(body.password);
      const result = await account.register({
        userAgent: request.headers['user-agent'],
        login: normalizeLogin(body.login),
        displayName: cleanDisplayName(body.displayName),
        password,
        passwordConfirm: body.passwordConfirm ?? password,
        guestId: normalizeGuestId(body.guestId),
        device: device(request)
      });
      switch (result.status) {
        case 'invalid_credentials':
          return reply.code(401).send(WRONG_CREDENTIALS);
        case 'invalid_login':
          return reply
            .code(400)
            .send(failure('Логин: 3–32 символа, латиница, цифры, . _ -', { code: 'invalid_login' }));
        case 'invalid_password':
          return reply.code(400).send(SHORT_PASSWORD);
        case 'password_mismatch':
          return reply.code(400).send(failure('Пароли не совпадают', { code: 'passwords_mismatch' }));
        case 'login_taken':
          return reply.code(409).send(failure('Этот логин уже занят', { code: 'login_taken' }));
        case 'reserved_name':
          return reply.code(400).send(RESERVED_NAME);
        case 'signed_in':
          return openSession(reply, 201, result, result.guestIdClaimed ? { guestIdClaimed: true } : {});
      }
    }
  );

  app.post(
    '/api/auth/login',
    {
      preValidation: optionalJsonBody,
      schema: { body: LoginBody, response: answers(SignedIn) }
    },
    async (request, reply) => {
      if (!withinLimit(reply, `login:${ctx.clientIp(request.raw)}`)) return reply;
      const result = await account.login({
        login: normalizeLogin(request.body.login),
        password: text(request.body.password),
        guestId: normalizeGuestId(request.body.guestId),
        device: device(request)
      });
      switch (result.status) {
        case 'invalid_credentials':
          return reply.code(401).send(WRONG_CREDENTIALS);
        case 'throttled':
          return tooMany(reply, result.retryAfterSeconds);
        case 'blocked':
          return blocked(reply, result);
        case 'deletion_pending':
          return reply.code(409).send({
            ...failure('Аккаунт ожидает удаления', { code: 'account_deletion_pending' }),
            deletionScheduledFor: result.deletionScheduledFor
          });
        case 'signed_in':
          return openSession(reply, 200, result);
      }
    }
  );

  app.post('/api/auth/logout', { schema: { response: answers(Done) } }, async (request, reply) => {
    await account.logout(deps.sessionToken(request.raw));
    return reply.header('Set-Cookie', deps.clearedSessionCookie()).send({ ok: true as const });
  });

  app.get('/api/auth/me', { schema: { response: answers(Me) } }, async (request) => {
    const user = selfUser((await ctx.resolveSession(request.raw))?.user);
    return { ok: true as const, user: user ? withNativeVoice(user) : null };
  });

  app.post(
    '/api/auth/recover',
    {
      preValidation: optionalJsonBody,
      schema: { body: RecoverBody, response: answers(Recovered) }
    },
    async (request, reply) => {
      const ipRate = deps.limiter.check(`recover:${ctx.clientIp(request.raw)}`);
      if (!ipRate.allowed) return tooMany(reply, ipRate.retryAfterSeconds);
      const login: string = normalizeLogin(request.body.login);
      // Keyed on the login too, so spreading guesses across addresses does not help.
      if (login && !withinLimit(reply, `recover-login:${login}`)) return reply;
      const result = await account.recover({
        userAgent: request.headers['user-agent'],
        login,
        code: request.body.code,
        newPassword: text(request.body.newPassword),
        device: device(request)
      });
      if (result.status === 'invalid_new_password') return reply.code(400).send(SHORT_PASSWORD);
      if (result.status === 'invalid_code')
        return reply.code(401).send(failure('Неверный логин или код восстановления', { code: 'invalid_recovery' }));
      if (result.status === 'blocked') return blocked(reply, result);
      return openSession(reply, 200, result, { recoveryCodes: { remaining: result.remaining } });
    }
  );

  app.post(
    '/api/auth/account/restore',
    {
      preValidation: optionalJsonBody,
      schema: { body: CredentialsBody, response: answers(SignedIn) }
    },
    async (request, reply) => {
      if (!account.deletionAvailable()) return reply.code(503).send(DELETION_UNAVAILABLE);
      if (!withinLimit(reply, `restore:${ctx.clientIp(request.raw)}`)) return reply;
      const result = await account.restore(
        {
          login: normalizeLogin(request.body.login),
          password: text(request.body.password),
          userAgent: request.headers['user-agent'],
          device: device(request)
        },
        request.log
      );
      if (result.status === 'expired')
        return reply.code(410).send(failure('Аккаунт уже удалён', { code: 'account_already_deleted' }));
      if (result.status === 'invalid_credentials') return reply.code(401).send(WRONG_CREDENTIALS);
      if (result.status === 'blocked') return blocked(reply, result);
      return openSession(reply, 200, result);
    }
  );

  // --- the signed-in account ------------------------------------------------------

  app.post(
    '/api/auth/profile',
    {
      preValidation: optionalJsonBody,
      schema: { body: ProfileBody, response: answers(SignedIn) }
    },
    async (request, reply) => {
      const me = await signedIn(request, reply);
      if (!me) return reply;
      const result = await account.updateProfile(me.user.id, cleanDisplayName(request.body.displayName), request.log);
      if (result.status === 'not_found') return reply.code(404).send(ACCOUNT_NOT_FOUND);
      if (result.status === 'reserved_name') return reply.code(400).send(RESERVED_NAME);
      return { ok: true as const, user: withNativeVoice(result.user) };
    }
  );

  app.post(
    '/api/auth/password',
    {
      preValidation: optionalJsonBody,
      schema: { body: PasswordBody, response: answers(Done) }
    },
    async (request, reply) => {
      const me = await signedInPerson(request, reply);
      if (!me) return reply;
      // Throttled on the account so a hijacked session cannot brute-force the
      // current password, the only secret guarding the rotation.
      if (!withinLimit(reply, `password:${me.user.id}`)) return reply;
      const result = await account.changePassword(
        me.user.id,
        text(request.body.currentPassword),
        text(request.body.newPassword)
      );
      switch (result.status) {
        case 'invalid_new_password':
          return reply.code(400).send(SHORT_PASSWORD);
        case 'not_found':
          return reply.code(404).send(ACCOUNT_NOT_FOUND);
        case 'invalid_password':
          return reply.code(400).send(failure('Неверный текущий пароль', { code: 'wrong_current_password' }));
        case 'changed':
          return reply.header('Set-Cookie', deps.clearedSessionCookie()).send({ ok: true as const });
      }
    }
  );

  app.get('/api/auth/security', { schema: { response: answers(Security) } }, async (request, reply) => {
    const me = await signedIn(request, reply);
    if (!me) return reply;
    return { ok: true as const, ...(await account.security(me.user.id)) };
  });

  app.post(
    '/api/auth/recovery-codes',
    {
      preValidation: optionalJsonBody,
      schema: { body: CurrentPasswordBody, response: answers(RecoveryCodesGenerated) }
    },
    async (request, reply) => {
      const me = await signedInPerson(request, reply);
      if (!me) return reply;
      // The password is the only secret guarding this, exactly as for a password change.
      if (!withinLimit(reply, `recovery-codes:${me.user.id}`)) return reply;
      const result = await account.generateRecoveryCodes(me.user.id, text(request.body.currentPassword));
      if (result.status === 'not_found') return reply.code(404).send(ACCOUNT_NOT_FOUND);
      if (result.status === 'invalid_password') return reply.code(400).send(WRONG_PASSWORD);
      return { ok: true as const, codes: result.codes, recoveryCodes: result.recoveryCodes };
    }
  );

  app.post(
    '/api/auth/recovery-codes/reminder/snooze',
    { schema: { response: answers(ReminderSnoozed) } },
    async (request, reply) => {
      const me = await signedInPerson(request, reply);
      if (!me) return reply;
      const result = await account.snoozeRecoveryCodesReminder(me.user.id);
      if (result.status === 'not_found') return reply.code(404).send(ACCOUNT_NOT_FOUND);
      return { ok: true as const, recoveryCodesReminder: { snoozedUntil: result.snoozedUntil } };
    }
  );

  app.get('/api/auth/sessions', { schema: { response: answers(Sessions) } }, async (request, reply) => {
    const me = await signedInPerson(request, reply);
    if (!me) return reply;
    return { ok: true as const, sessions: await account.listSessions(me.user.id, me.session.tokenHash) };
  });

  app.post(
    '/api/auth/sessions/revoke-others',
    { schema: { response: answers(SessionsRevoked) } },
    async (request, reply) => {
      const me = await signedInPerson(request, reply);
      if (!me) return reply;
      return { ok: true as const, revoked: await account.revokeOtherSessions(me.user.id, me.session.tokenHash) };
    }
  );

  app.delete(
    '/api/auth/sessions/:sessionId',
    {
      schema: { params: SessionIdParams, response: answers(Done) }
    },
    async (request, reply) => {
      const me = await signedInPerson(request, reply);
      if (!me) return reply;
      const result = await account.revokeSession(me.user.id, me.session.publicId, request.params.sessionId);
      if (result.status === 'current_session')
        return reply
          .code(400)
          .send(failure('Чтобы завершить этот сеанс, выйдите из аккаунта', { code: 'current_session' }));
      if (result.status === 'not_found')
        return reply.code(404).send(failure('Сеанс не найден', { code: 'session_not_found' }));
      return { ok: true as const };
    }
  );

  app.get('/api/auth/whats-new', { schema: { response: answers(WhatsNewAnswer) } }, async (request, reply) => {
    const me = await signedIn(request, reply);
    if (!me) return reply;
    return { ok: true as const, whatsNew: await account.whatsNew(me.user.id) };
  });

  app.post('/api/auth/whats-new/seen', { schema: { response: answers(WhatsNewAnswer) } }, async (request, reply) => {
    const me = await signedIn(request, reply);
    if (!me) return reply;
    const body = request.body;
    if (body !== undefined && !Value.Check(WhatsNewSeenBody, body))
      return reply.code(400).send(failure('Invalid request', { code: 'invalid_request' }));
    const result = await account.markWhatsNewSeen(me.user.id, body?.release);
    if (result.status === 'not_found') return reply.code(404).send(ACCOUNT_NOT_FOUND);
    return { ok: true as const, whatsNew: result.whatsNew };
  });

  app.post('/api/auth/app-prompt/seen', { schema: { response: answers(AppPromptSeen) } }, async (request, reply) => {
    const me = await signedIn(request, reply);
    if (!me) return reply;
    const result = await account.markAppPromptSeen(me.user.id);
    if (result.status === 'not_found') return reply.code(404).send(ACCOUNT_NOT_FOUND);
    return { ok: true as const, appPromptSeen: true as const };
  });

  app.post(
    '/api/auth/feedback-card/hidden',
    { schema: { response: answers(FeedbackCardHidden) } },
    async (request, reply) => {
      const me = await signedIn(request, reply);
      if (!me) return reply;
      const result = await account.hideFeedbackCard(me.user.id);
      if (result.status === 'not_found') return reply.code(404).send(ACCOUNT_NOT_FOUND);
      return { ok: true as const, feedbackCardHidden: true as const };
    }
  );

  app.get('/api/auth/login-alerts', { schema: { response: answers(LoginAlerts) } }, async (request, reply) => {
    const me = await signedIn(request, reply);
    if (!me) return reply;
    return { ok: true as const, alerts: await account.loginAlerts(me.user.id, me.session.publicId) };
  });

  for (const resolution of ['confirm', 'deny'] as const) {
    app.post(
      `/api/auth/login-alerts/:alertId/${resolution}`,
      {
        schema: { params: AlertIdParams, response: answers(LoginAlertResolved) }
      },
      async (request, reply) => {
        const me = await signedIn(request, reply);
        if (!me) return reply;
        const { params } = request;
        const result = await account.resolveLoginAlert(
          me.user.id,
          me.session.publicId,
          params.alertId,
          resolution === 'confirm' ? 'confirmed' : 'denied'
        );
        if (result.status === 'not_found')
          return reply
            .code(404)
            .send(failure('Вход не найден или на него уже ответили', { code: 'login_alert_not_found' }));
        const { status: _status, ...answer } = result;
        return { ok: true as const, ...answer };
      }
    );
  }

  app.get('/api/auth/account/deletion', { schema: { response: answers(DeletionPreview) } }, async (request, reply) => {
    const me = await signedIn(request, reply);
    if (!me) return reply;
    const result = await account.deletionPreview(me.user.id);
    if (result.status === 'unavailable') return reply.code(503).send(DELETION_UNAVAILABLE);
    return { ok: true as const, ...result.preview };
  });

  app.post(
    '/api/auth/account/deletion',
    {
      preValidation: optionalJsonBody,
      schema: { body: CurrentPasswordBody, response: answers(DeletionScheduled) }
    },
    async (request, reply) => {
      const me = await signedIn(request, reply);
      if (!me) return reply;
      if (!account.deletionAvailable()) return reply.code(503).send(DELETION_UNAVAILABLE);
      if (!withinLimit(reply, `account-deletion:${me.user.id}`)) return reply;
      const result = await account.requestDeletion(me.user.id, text(request.body.currentPassword), request.log);
      switch (result.status) {
        case 'unavailable':
          return reply.code(503).send(DELETION_UNAVAILABLE);
        case 'invalid_password':
          return reply.code(400).send(WRONG_PASSWORD);
        case 'not_found':
          return reply.code(404).send(ACCOUNT_NOT_FOUND);
        case 'already_requested':
          return reply.code(409).send({
            ...failure('Аккаунт уже ожидает удаления', { code: 'account_deletion_pending' }),
            deletionScheduledFor: result.deletionScheduledFor
          });
        case 'scheduled':
          // Native requests share an OS CookieJar: a delayed clear could erase
          // a newer sign-in before JavaScript can reject the old response.
          // The deleted account's tokens are already revoked server-side; the
          // user agent changes only cookie delivery, never authentication.
          if (!parseAndroidAppVersion(request.headers['user-agent'])) {
            reply.header('Set-Cookie', deps.clearedSessionCookie());
          }
          return reply.send({ ok: true as const, deletionScheduledFor: result.deletionScheduledFor });
      }
    }
  );
}
