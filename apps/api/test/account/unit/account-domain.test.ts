// Branch-by-branch proofs for accounts (domains/account): the service on a
// fake user store, the /api/auth routes on a bare Fastify app, and the
// session cookie. The HTTP suites (auth, account-*-http) cover the database.

import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fastify, { type FastifyInstance } from 'fastify';

import {
  createAccountService,
  type AccountDeletionRepository,
  type AccountService,
  type AccountUserStore
} from '../../../src/domains/account/account.service.ts';
import type { AccountRestore, DeletionRequest } from '../../../src/domains/account/account-deletion.repository.ts';
import { registerAccountRoutes } from '../../../src/domains/account/account.routes.ts';
import { OFFICIAL_ACCOUNT_ID } from '@voiceroom/shared/official-account';
import { createSessionCookies, parseCookies } from '../../../src/domains/account/session-cookie.ts';
import type { ApiContext } from '../../../src/app/context.ts';
import { registerHttpKit } from '../../../src/platform/http/http-kit.ts';
import { fake, recordingLogger, storedUser, publicUser, loginAlert } from '../../fakes/index.ts';
import { defined } from '../../helpers/assert-defined.ts';
import { recordingService, type Answers } from '../../helpers/recording-service.ts';

const DEVICE = { userAgent: 'UA', locationLabel: 'Berlin' };
const device = async () => DEVICE;
const USER = storedUser({ id: 'user-1', login: 'alice', displayName: 'Alice' });
const ALERT = { id: 'a1', kind: 'login' as const, client: '', os: '', location: '', createdAt: 1 };
const SESSION = { id: 'pub-1', current: true, client: '', os: '', location: '', lastSeenAt: 1 };

// --- session cookie -------------------------------------------------------------

test('the session cookie is HttpOnly, Lax, Secure when asked and tolerant when read', () => {
  const secure = createSessionCookies({ name: 'vr_session', secure: true, maxAgeSeconds: 90.7 });
  assert.equal(secure.issue('a b'), 'vr_session=a%20b; Path=/; HttpOnly; SameSite=Lax; Max-Age=90; Secure');
  assert.equal(secure.clear(), 'vr_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0; Secure');
  const plain = createSessionCookies({ name: 'vr_session', secure: false, maxAgeSeconds: -5 });
  assert.equal(plain.issue('t'), 'vr_session=t; Path=/; HttpOnly; SameSite=Lax; Max-Age=0');
  assert.equal(plain.read({ headers: { cookie: 'x=1; vr_session=tok%21; =bad; broken; y=%E0%A4%A' } }), 'tok!');
  assert.equal(plain.read({ headers: {} }), '');
  assert.deepEqual(parseCookies(null), {});
  assert.deepEqual(parseCookies({ headers: { cookie: 'a=1; b=%zz' } }), { a: '1' });
});

// --- service ----------------------------------------------------------------------

function harness(
  overrides: Partial<AccountUserStore> = {},
  {
    deletions = {},
    noDeletions = false
  }: { deletions?: Partial<AccountDeletionRepository>; noDeletions?: boolean } = {}
) {
  const logger = recordingLogger();
  const calls = {
    ended: new Array<{ userId?: string | null; tokenHashes?: string[] | null }>(),
    notified: new Array<unknown>(),
    pushes: new Array<string>(),
    refreshed: new Array<string>(),
    broadcast: new Array<string>(),
    sessions: new Array<unknown>(),
    reset: new Array<string>(),
    get errors() {
      return logger.records.filter((record) => record.level === 'error').map((record) => record.evt);
    }
  };
  const users: AccountUserStore = {
    async createUser(input) {
      return input.login === 'taken'
        ? { status: 'login_taken' }
        : { status: 'created', user: storedUser({ id: 'new-1', login: input.login }) };
    },
    async createSession(input) {
      calls.sessions.push(input);
      return { token: 'tok', publicId: 'pub-1', tokenHash: 'hash-tok', expiresAt: 1 };
    },
    async getUserById(userId) {
      return storedUser({ id: userId, login: 'reloaded', displayName: 'Reloaded' });
    },
    async verifyCredentials(login, password) {
      return password === 'right-password' ? { ...USER, deletionRequestedAt: login === 'leaving' ? 1000 : null } : null;
    },
    async deleteSession() {
      return true;
    },
    async updateDisplayName({ userId, displayName }) {
      return userId === 'gone'
        ? null
        : storedUser({ id: userId, ...(displayName === undefined ? {} : { displayName }) });
    },
    async changePassword({ userId, currentPassword }) {
      return {
        status: userId === 'gone' ? 'not_found' : currentPassword === 'right-password' ? 'updated' : 'invalid_password'
      };
    },
    async getRecoveryCodesStatus() {
      return { remaining: 3, generatedAt: null };
    },
    async getAccountNotices() {
      return { recoveryCodesReminderSnoozedUntil: 5, whatsNewSeen: '2.6.0' };
    },
    async snoozeRecoveryCodesReminder({ userId }) {
      return userId === 'gone' ? { status: 'not_found', snoozedUntil: null } : { status: 'snoozed', snoozedUntil: 9 };
    },
    async markWhatsNewSeen({ userId, release }) {
      return userId === 'gone'
        ? { status: 'not_found', whatsNewSeen: null }
        : { status: 'seen', whatsNewSeen: release ?? '2.6.0' };
    },
    async markAppPromptSeen({ userId }) {
      return userId === 'gone'
        ? { status: 'not_found', appPromptSeenAt: null }
        : { status: 'seen', appPromptSeenAt: 1 };
    },
    async hideFeedbackCard({ userId }) {
      return userId === 'gone' ? { status: 'not_found' } : { status: 'hidden' };
    },
    async listPendingLoginAlerts() {
      return [ALERT];
    },
    async resolveLoginAlert({ alertId, resolution }) {
      return alertId === 'missing'
        ? { status: 'not_found' }
        : { status: 'resolved', revokedTokenHash: resolution === 'denied' ? 'hash-x' : null };
    },
    async listSessions() {
      return [SESSION];
    },
    async revokeSession({ publicId }) {
      return publicId === 'other' ? { status: 'revoked', tokenHash: 'hash-o' } : { status: 'not_found' };
    },
    async revokeOtherSessions() {
      return { tokenHashes: ['h1', 'h2'] };
    },
    async generateRecoveryCodes({ userId, currentPassword }) {
      if (userId === 'gone') return { status: 'not_found', codes: [] };
      return currentPassword === 'right-password'
        ? { status: 'generated', codes: ['aaaabbbbcccc'], generatedAt: 7 }
        : { status: 'invalid_password', codes: [] };
    },
    async recoverWithCode({ code }) {
      return code === 'good'
        ? { status: 'recovered', user: storedUser(), remaining: 4 }
        : { status: 'invalid', user: null, remaining: 0 };
    },
    async recordLogin({ kind }) {
      if (kind === 'register') throw new Error('audit down');
      return {
        alert:
          kind === 'recovery'
            ? loginAlert('alert-1', { kind: 'recovery', client: 'Firefox', os: 'Linux', location: 'Berlin' })
            : kind === 'login'
              ? loginAlert('alert-2')
              : null
      };
    },
    ...overrides
  };
  const requests: Record<string, DeletionRequest> = {
    'right-password': { status: 'requested', scheduledFor: 99 },
    again: { status: 'already_requested', scheduledFor: 88 },
    missing: { status: 'not_found' }
  };
  const restores: Record<string, AccountRestore> = {
    ok: { status: 'restored', userId: 'user-1', passwordHash: USER.passwordHash },
    old: { status: 'expired', userId: null }
  };
  const repository: AccountDeletionRepository = {
    async isLoginReserved(login) {
      return login === 'reserved';
    },
    async previewDeletion() {
      return { graceDays: 7, rooms: [] };
    },
    async requestDeletion({ currentPassword }) {
      return (
        (typeof currentPassword === 'string' ? requests[currentPassword] : undefined) ?? { status: 'invalid_password' }
      );
    },
    async restoreAccount({ login }) {
      return restores[login] ?? { status: 'invalid', userId: null };
    },
    ...deletions
  };
  const service = createAccountService({
    users: () => users,
    deletions: () => (noDeletions ? null : repository),
    loginFailures: {
      reserve: (key) =>
        key === 'locked'
          ? { allowed: false, retryAfterSeconds: 30 }
          : key === 'locked-nowait'
            ? { allowed: false }
            : { allowed: true, retryAfterSeconds: 0 },
      reset: (key) => calls.reset.push(key)
    },
    endSessionConnections: async (input) => {
      calls.ended.push(input);
    },
    notifyUser: (userId, event) => calls.notified.push(event.type),
    queuePush: async (userId, payload) => {
      calls.pushes.push(payload.title);
    },
    refreshActiveProfile: (user) => calls.refreshed.push(user.id),
    broadcastProfileToFriends: async (user) => {
      calls.broadcast.push(user.id);
    },
    logger: () => logger
  });
  return { calls, service };
}

test('registration validates, keeps deleted logins taken and survives a failed sign-in record', async () => {
  const { calls, service } = harness();
  const base = {
    login: 'bob',
    displayName: 'Bob',
    password: 'long-password',
    passwordConfirm: 'long-password',
    device
  };
  assert.equal((await service.register({ ...base, login: '' })).status, 'invalid_login');
  assert.equal(
    (await service.register({ ...base, password: 'short', passwordConfirm: 'short' })).status,
    'invalid_password'
  );
  assert.equal((await service.register({ ...base, passwordConfirm: 'other-password' })).status, 'password_mismatch');
  assert.equal((await service.register({ ...base, login: 'reserved' })).status, 'login_taken');
  assert.equal((await service.register({ ...base, login: 'taken' })).status, 'login_taken');
  const created = await service.register(base);
  assert.equal(created.status, 'signed_in');
  assert.equal(created.token, 'tok');
  assert.equal(created.user?.login, 'reloaded');
  assert.deepEqual(calls.sessions[0], {
    credentialProof: { userId: 'new-1', passwordHash: storedUser().passwordHash },
    ...DEVICE
  });
  assert.equal(calls.errors.length, 1);
  assert.equal((await harness({}, { noDeletions: true }).service.register(base)).status, 'signed_in');
});

test('sign-in checks credentials, throttles per login and offers a restore to pending deletions', async () => {
  const { calls, service } = harness();
  assert.equal((await service.login({ login: '', password: 'x', device })).status, 'invalid_credentials');
  assert.equal((await service.login({ login: 'alice', password: '', device })).status, 'invalid_credentials');
  assert.deepEqual(await service.login({ login: 'locked', password: 'x', device }), {
    status: 'throttled',
    retryAfterSeconds: 30
  });
  assert.deepEqual(await service.login({ login: 'locked-nowait', password: 'x', device }), {
    status: 'throttled',
    retryAfterSeconds: 0
  });
  assert.equal((await service.login({ login: 'alice', password: 'wrong', device })).status, 'invalid_credentials');
  assert.deepEqual(calls.reset, []);
  const pending = await service.login({ login: 'leaving', password: 'right-password', device });
  assert.equal(pending.status, 'deletion_pending');
  assert.ok(pending.deletionScheduledFor > 1000);
  const ok = await service.login({ login: 'alice', password: 'right-password', device });
  assert.equal(ok.status, 'signed_in');
  assert.deepEqual(calls.reset, ['leaving', 'alice']);
  assert.deepEqual(calls.notified, ['account.login.new']);
  assert.deepEqual(calls.pushes, ['Новый вход в аккаунт']);
});

test('sign-out ends the session and what it holds open', async () => {
  const { calls, service } = harness();
  await service.logout('');
  assert.equal(calls.ended.length, 0);
  await service.logout('tok');
  assert.equal(calls.ended[0]?.tokenHashes?.length, 1);
});

test('profile, password, notices and recovery codes', async () => {
  const { calls, service } = harness();
  assert.equal((await service.updateProfile('gone', 'X')).status, 'not_found');
  assert.equal((await service.updateProfile('user-1', 'New')).status, 'updated');
  assert.deepEqual([calls.refreshed, calls.broadcast], [['user-1'], ['user-1']]);

  assert.equal((await service.changePassword('user-1', 'x', 'short')).status, 'invalid_new_password');
  assert.equal((await service.changePassword('gone', 'x', 'long-password')).status, 'not_found');
  assert.equal((await service.changePassword('user-1', 'wrong', 'long-password')).status, 'invalid_password');
  assert.equal((await service.changePassword('user-1', 'right-password', 'long-password')).status, 'changed');
  assert.deepEqual(calls.ended.at(-1), { userId: 'user-1' });

  assert.deepEqual(await service.security('user-1'), {
    recoveryCodes: { remaining: 3, generatedAt: null },
    recoveryCodesReminder: { snoozedUntil: 5 }
  });
  assert.deepEqual(await service.snoozeRecoveryCodesReminder('user-1'), { status: 'snoozed', snoozedUntil: 9 });
  assert.equal((await service.snoozeRecoveryCodesReminder('gone')).status, 'not_found');
  assert.deepEqual(await service.whatsNew('user-1'), { lastSeen: '2.6.0' });
  assert.deepEqual(await service.markWhatsNewSeen('user-1'), { status: 'seen', whatsNew: { lastSeen: '2.6.0' } });
  assert.deepEqual(await service.markWhatsNewSeen('user-1', 'web/1.5.0'), {
    status: 'seen',
    whatsNew: { lastSeen: 'web/1.5.0' }
  });
  assert.equal((await service.markWhatsNewSeen('gone')).status, 'not_found');
  assert.equal((await service.markAppPromptSeen('user-1')).status, 'seen');
  assert.equal((await service.markAppPromptSeen('gone')).status, 'not_found');
  assert.equal((await service.hideFeedbackCard('user-1')).status, 'hidden');
  assert.equal((await service.hideFeedbackCard('gone')).status, 'not_found');

  assert.equal((await service.generateRecoveryCodes('gone', 'x')).status, 'not_found');
  assert.equal((await service.generateRecoveryCodes('user-1', 'wrong')).status, 'invalid_password');
  const generated = await service.generateRecoveryCodes('user-1', 'right-password');
  assert.ok('codes' in generated);
  assert.equal(generated.recoveryCodes.remaining, 1);
  assert.equal(generated.codes.length, 1);
  const empty = await harness({
    async generateRecoveryCodes() {
      return { status: 'generated', codes: [], generatedAt: 1 };
    }
  }).service.generateRecoveryCodes('user-1', 'p');
  assert.ok('codes' in empty);
  assert.deepEqual(empty.codes, []);
});

test('sessions and sign-in alerts', async () => {
  const { calls, service } = harness();
  assert.deepEqual(await service.listSessions('user-1', 'hash'), [SESSION]);
  assert.deepEqual(await service.loginAlerts('user-1', 'pub-1'), [ALERT]);
  assert.equal((await service.revokeSession('user-1', 'PUB-1', 'pub-1')).status, 'current_session');
  assert.equal((await service.revokeSession('user-1', 'pub-1', 42)).status, 'not_found');
  assert.equal((await service.revokeSession('user-1', 'pub-1', 'other')).status, 'revoked');
  assert.deepEqual(calls.ended.at(-1), { userId: 'user-1', tokenHashes: ['hash-o'] });
  assert.equal(await service.revokeOtherSessions('user-1', 'keep'), 2);

  assert.equal((await service.resolveLoginAlert('user-1', 'pub-1', 'missing', 'confirmed')).status, 'not_found');
  assert.deepEqual(await service.resolveLoginAlert('user-1', 'pub-1', 'A1', 'confirmed'), {
    status: 'resolved',
    resolution: 'confirmed'
  });
  assert.deepEqual(await service.resolveLoginAlert('user-1', 'pub-1', 'A1', 'denied'), {
    status: 'resolved',
    resolution: 'denied',
    sessionEnded: true,
    recoveryCodes: { remaining: 3, generatedAt: null }
  });
  assert.deepEqual(calls.ended.at(-1), { userId: 'user-1', tokenHashes: ['hash-x'] });
  assert.deepEqual(calls.notified, ['account.login.resolved', 'account.login.resolved']);
});

test('recovery replaces the password, ends other sessions and asks the other devices', async () => {
  const { calls, service } = harness();
  assert.equal(
    (await service.recover({ login: 'alice', code: 'good', newPassword: 'short', device })).status,
    'invalid_new_password'
  );
  assert.equal(
    (await service.recover({ login: 'alice', code: 'bad', newPassword: 'long-password', device })).status,
    'invalid_code'
  );
  const recovered = await service.recover({ login: 'alice', code: 'good', newPassword: 'long-password', device });
  assert.equal(recovered.status, 'signed_in');
  assert.equal(recovered.remaining, 4);
  assert.deepEqual(calls.ended, [{ userId: 'user-1' }]);
  assert.deepEqual(calls.pushes, ['Вход по коду восстановления']);
  const noRemaining = await harness({
    async recoverWithCode() {
      return { status: 'recovered', user: storedUser({ id: 'u' }), remaining: 0 };
    }
  }).service.recover({ login: 'a', code: 'c', newPassword: 'long-password', device });
  assert.ok('remaining' in noRemaining);
  assert.equal(noRemaining.remaining, 0);
});

test('account deletion: preview, request, restore', async () => {
  const off = harness({}, { noDeletions: true }).service;
  assert.equal(off.deletionAvailable(), false);
  assert.equal((await off.deletionPreview('user-1')).status, 'unavailable');
  assert.equal((await off.requestDeletion('user-1', 'x')).status, 'unavailable');

  const { calls, service } = harness();
  assert.equal(service.deletionAvailable(), true);
  assert.deepEqual(await service.deletionPreview('user-1'), {
    status: 'preview',
    preview: { graceDays: 7, rooms: [] }
  });
  assert.equal((await service.requestDeletion('user-1', 'wrong')).status, 'invalid_password');
  assert.equal((await service.requestDeletion('user-1', 'missing')).status, 'not_found');
  assert.deepEqual(await service.requestDeletion('user-1', 'again'), {
    status: 'already_requested',
    deletionScheduledFor: 88
  });
  assert.deepEqual(await service.requestDeletion('user-1', 'right-password'), {
    status: 'scheduled',
    deletionScheduledFor: 99
  });
  assert.deepEqual(calls.ended, [{ userId: 'user-1' }]);
  assert.deepEqual(calls.broadcast, ['user-1']);
  const vanished = harness({
    async getUserById() {
      return null;
    }
  });
  await vanished.service.requestDeletion('user-1', 'right-password');
  assert.deepEqual(vanished.calls.broadcast, []);

  assert.equal((await service.restore({ login: '', password: 'p', device })).status, 'invalid_credentials');
  assert.equal((await service.restore({ login: 'x', password: 'p', device })).status, 'invalid_credentials');
  assert.equal((await service.restore({ login: 'old', password: 'p', device })).status, 'expired');
  assert.equal((await service.restore({ login: 'ok', password: 'p', device })).status, 'signed_in');
});

// --- routes -----------------------------------------------------------------------

type Session = Awaited<ReturnType<ApiContext['resolveSession']>>;

function routeApp(
  t: TestContext,
  outcomes: Answers<AccountService> = {},
  {
    session = null,
    limited = [],
    deletionAvailable = true
  }: { session?: Session; limited?: string[]; deletionAvailable?: boolean } = {}
) {
  const app = fastify();
  registerHttpKit(app, { securityHeaders: () => ({}), recordRequest() {}, logRequest() {}, logHandlerFailure() {} });
  const me = { ...publicUser('user-1'), hasUsedDesktopApp: false, appPromptSeen: true };
  const opened = { status: 'signed_in', token: 'tok', user: me } as const;
  const { service, seen } = recordingService<AccountService>({
    register: opened,
    login: opened,
    logout: undefined,
    recover: { ...opened, remaining: 2 },
    restore: opened,
    updateProfile: { status: 'updated', user: me },
    changePassword: { status: 'changed' },
    security: {
      recoveryCodes: { remaining: 0, generatedAt: null },
      recoveryCodesReminder: { snoozedUntil: null }
    },
    generateRecoveryCodes: {
      status: 'generated',
      codes: ['c'],
      recoveryCodes: { remaining: 1, generatedAt: 1 }
    },
    snoozeRecoveryCodesReminder: { status: 'snoozed', snoozedUntil: 3 },
    listSessions: [],
    revokeOtherSessions: 2,
    revokeSession: { status: 'revoked' },
    whatsNew: { lastSeen: '2.8.0' },
    markWhatsNewSeen: { status: 'seen', whatsNew: { lastSeen: 'web/1.5.0' } },
    markAppPromptSeen: { status: 'seen' },
    hideFeedbackCard: { status: 'hidden' },
    loginAlerts: [],
    resolveLoginAlert: { status: 'resolved', resolution: 'confirmed' },
    deletionPreview: { status: 'preview', preview: { graceDays: 7, rooms: [] } },
    requestDeletion: { status: 'scheduled', deletionScheduledFor: 5 },
    ...outcomes
  });
  const account = fake<AccountService>({ ...service, deletionAvailable: () => deletionAvailable });
  registerAccountRoutes(
    app,
    {
      logger: fake<ApiContext['logger']>(),
      clientIp: () => '203.0.113.1',
      resolveSession: async () => session,
      hashIp: (ip: string) => ip
    },
    {
      account,
      nativeVoiceCapability: (accountId) => ({ defaultEnabled: accountId === 'user-1' }),
      limiter: {
        check: (key) =>
          limited.some((prefix) => key.startsWith(prefix))
            ? { allowed: false, retryAfterSeconds: 11 }
            : { allowed: true, retryAfterSeconds: 0 }
      },
      sessionCookie: (token) => `vr_session=${token}`,
      clearedSessionCookie: () => 'vr_session=',
      sessionToken: () => 'raw-token',
      device: async () => DEVICE
    }
  );
  t.after(() => app.close());
  return { app, seen };
}

const SIGNED_IN = { user: storedUser(), session: { publicId: 'pub-1', tokenHash: 'hash-1' } };

type Body = { ok?: boolean; error?: string; user?: { id: string; nativeVoice?: { defaultEnabled: boolean } } } & Record<
  string,
  unknown
>;

type Method = 'GET' | 'POST' | 'DELETE';

async function call(app: FastifyInstance, method: Method, url: string, payload?: object) {
  const response = await app.inject({
    method,
    url,
    ...(payload === undefined ? {} : { payload })
  });
  return {
    status: response.statusCode,
    body: response.json<Body>(),
    cookie: response.headers['set-cookie'],
    retryAfter: response.headers['retry-after']
  };
}

test('announcement routes return the last seen release and validate bodies when sent', async (t) => {
  const { app, seen } = routeApp(t, {}, { session: SIGNED_IN });
  const pathname = '/api/auth/whats-new';
  assert.deepEqual((await call(app, 'GET', pathname)).body, { ok: true, whatsNew: { lastSeen: '2.8.0' } });
  const noBody = await call(app, 'POST', `${pathname}/seen`);
  assert.equal(noBody.status, 200);
  assert.deepEqual(noBody.body, { ok: true, whatsNew: { lastSeen: 'web/1.5.0' } });
  assert.deepEqual(seen.markWhatsNewSeen, ['user-1', undefined]);

  for (const body of [{}, { release: '2.8.0' }, { release: 'web/v1.5.0' }, { release: 150 }]) {
    const malformed = await call(app, 'POST', `${pathname}/seen`, body);
    assert.equal(malformed.status, 400);
    assert.equal(malformed.body.code, 'invalid_request');
  }
  const jsonNull = await app.inject({
    method: 'POST',
    url: `${pathname}/seen`,
    headers: { 'content-type': 'application/json' },
    payload: 'null'
  });
  assert.equal(jsonNull.statusCode, 400);
  assert.deepEqual(seen.markWhatsNewSeen, ['user-1', undefined]);

  const acknowledgement = await call(app, 'POST', `${pathname}/seen`, { release: 'web/1.5.0' });
  assert.equal(acknowledgement.status, 200);
  assert.deepEqual(acknowledgement.body, { ok: true, whatsNew: { lastSeen: 'web/1.5.0' } });
  assert.deepEqual(seen.markWhatsNewSeen, ['user-1', 'web/1.5.0']);

  const missingAccount = routeApp(t, { markWhatsNewSeen: { status: 'not_found' } }, { session: SIGNED_IN });
  const refusal = await call(missingAccount.app, 'POST', `${pathname}/seen`);
  assert.deepEqual([refusal.status, refusal.body.error], [404, 'Аккаунт не найден']);
});

test('entry routes set the cookie and map every refusal', async (t) => {
  const { app, seen } = routeApp(t);
  const registered = await call(app, 'POST', '/api/auth/register', {
    login: ' Alice ',
    displayName: ' A ',
    password: 'pw'
  });
  assert.deepEqual([registered.status, registered.cookie, registered.body.user?.id], [201, 'vr_session=tok', 'user-1']);
  const [registration] = defined(seen.register, 'the register call');
  assert.equal(registration.login, 'alice');
  assert.equal(registration.passwordConfirm, 'pw');
  assert.deepEqual(await registration.device(), DEVICE);
  assert.equal((await call(app, 'POST', '/api/auth/login', { login: 'a', password: 'p' })).cookie, 'vr_session=tok');
  assert.equal(defined(seen.login, 'the login call')[0].password, 'p');
  const out = await call(app, 'POST', '/api/auth/logout');
  assert.deepEqual([out.body, out.cookie], [{ ok: true }, 'vr_session=']);
  assert.deepEqual(seen.logout, ['raw-token']);
  const recovered = await call(app, 'POST', '/api/auth/recover', { login: 'alice', code: 'c', newPassword: 'n' });
  assert.deepEqual(recovered.body.recoveryCodes, { remaining: 2 });
  assert.equal(
    (await call(app, 'POST', '/api/auth/account/restore', { login: 'a', password: 'p' })).cookie,
    'vr_session=tok'
  );

  const cases: Array<[Answers<AccountService>, string, number, string]> = [
    [
      { register: { status: 'invalid_login' } },
      '/api/auth/register',
      400,
      'Логин: 3–32 символа, латиница, цифры, . _ -'
    ],
    [
      { register: { status: 'invalid_password' } },
      '/api/auth/register',
      400,
      'Пароль должен быть не короче 8 символов'
    ],
    [{ register: { status: 'password_mismatch' } }, '/api/auth/register', 400, 'Пароли не совпадают'],
    [{ register: { status: 'login_taken' } }, '/api/auth/register', 409, 'Этот логин уже занят'],
    [{ register: { status: 'invalid_credentials' } }, '/api/auth/register', 401, 'Неверный логин или пароль'],
    [{ login: { status: 'invalid_credentials' } }, '/api/auth/login', 401, 'Неверный логин или пароль'],
    [
      { login: { status: 'throttled', retryAfterSeconds: 4 } },
      '/api/auth/login',
      429,
      'Слишком много попыток, попробуйте позже'
    ],
    [
      { recover: { status: 'invalid_new_password' } },
      '/api/auth/recover',
      400,
      'Пароль должен быть не короче 8 символов'
    ],
    [{ recover: { status: 'invalid_code' } }, '/api/auth/recover', 401, 'Неверный логин или код восстановления'],
    [{ restore: { status: 'expired' } }, '/api/auth/account/restore', 410, 'Аккаунт уже удалён'],
    [{ restore: { status: 'invalid_credentials' } }, '/api/auth/account/restore', 401, 'Неверный логин или пароль']
  ];
  for (const [outcome, url, status, error] of cases) {
    const response = await call(routeApp(t, outcome).app, 'POST', url, {});
    assert.deepEqual([response.status, response.body.error], [status, error], JSON.stringify(outcome));
    assert.equal(response.cookie, undefined);
  }
  const pending = await call(
    routeApp(t, { login: { status: 'deletion_pending', deletionScheduledFor: 77 } }).app,
    'POST',
    '/api/auth/login',
    {}
  );
  assert.deepEqual(pending.body, {
    ok: false,
    error: 'Аккаунт ожидает удаления',
    code: 'account_deletion_pending',
    deletionScheduledFor: 77
  });
});

test('entry routes are rate limited per address and per login', async (t) => {
  for (const [prefix, url] of [
    ['register:', '/api/auth/register'],
    ['login:', '/api/auth/login'],
    ['recover:', '/api/auth/recover'],
    ['restore:', '/api/auth/account/restore']
  ] as const) {
    const response = await call(routeApp(t, {}, { limited: [prefix] }).app, 'POST', url, { login: 'alice' });
    assert.deepEqual([response.status, response.retryAfter], [429, '11'], url);
  }
  const perLogin = routeApp(t, {}, { limited: ['recover-login:'] });
  assert.equal((await call(perLogin.app, 'POST', '/api/auth/recover', { login: 'alice' })).status, 429);
  assert.equal((await call(perLogin.app, 'POST', '/api/auth/recover', {})).status, 200);
  const off = await call(routeApp(t, {}, { deletionAvailable: false }).app, 'POST', '/api/auth/account/restore', {});
  assert.deepEqual([off.status, off.body.error], [503, 'Удаление аккаунта сейчас недоступно']);
});

test('me answers null without a session', async (t) => {
  assert.deepEqual((await call(routeApp(t).app, 'GET', '/api/auth/me')).body, { ok: true, user: null });
  const me = await call(
    routeApp(t, {}, { session: { ...SIGNED_IN, user: storedUser({ id: 'user-1', login: 'alice' }) } }).app,
    'GET',
    '/api/auth/me'
  );
  assert.equal(me.body.user?.id, 'user-1');
  assert.deepEqual(me.body.user?.nativeVoice, { defaultEnabled: true });
});

const ACCOUNT_ROUTES: Array<[Method, string, object?]> = [
  ['POST', '/api/auth/profile', {}],
  ['POST', '/api/auth/password', {}],
  ['GET', '/api/auth/security'],
  ['POST', '/api/auth/recovery-codes', {}],
  ['POST', '/api/auth/recovery-codes/reminder/snooze'],
  ['GET', '/api/auth/sessions'],
  ['POST', '/api/auth/sessions/revoke-others'],
  ['DELETE', '/api/auth/sessions/pub-2'],
  ['GET', '/api/auth/whats-new'],
  ['POST', '/api/auth/whats-new/seen'],
  ['POST', '/api/auth/app-prompt/seen'],
  ['POST', '/api/auth/feedback-card/hidden'],
  ['GET', '/api/auth/login-alerts'],
  ['POST', '/api/auth/login-alerts/a1/confirm'],
  ['POST', '/api/auth/login-alerts/a1/deny'],
  ['GET', '/api/auth/account/deletion'],
  ['POST', '/api/auth/account/deletion', {}]
];

test('every account route needs a session and answers it', async (t) => {
  const anonymous = routeApp(t).app;
  const signedIn = routeApp(t, {}, { session: SIGNED_IN });
  for (const [method, url, payload] of ACCOUNT_ROUTES) {
    const refused = await call(anonymous, method, url, payload);
    assert.deepEqual(
      [refused.status, refused.body],
      [401, { ok: false, error: 'Требуется вход', code: 'authentication_required' }],
      url
    );
    const answered = await call(signedIn.app, method, url, payload);
    assert.equal(answered.status, 200, url);
    assert.equal(answered.body.ok, true, url);
  }
  assert.deepEqual(signedIn.seen.revokeSession, ['user-1', 'pub-1', 'pub-2']);
  assert.deepEqual(signedIn.seen.resolveLoginAlert, ['user-1', 'pub-1', 'a1', 'denied']);
  assert.deepEqual(signedIn.seen.listSessions, ['user-1', 'hash-1']);
  const password = await call(signedIn.app, 'POST', '/api/auth/password', { currentPassword: 'a', newPassword: 'b' });
  assert.equal(password.cookie, 'vr_session=');
  assert.deepEqual(signedIn.seen.changePassword, ['user-1', 'a', 'b']);
  const deletion = await call(signedIn.app, 'POST', '/api/auth/account/deletion', { currentPassword: 'p' });
  assert.deepEqual([deletion.body, deletion.cookie], [{ ok: true, deletionScheduledFor: 5 }, 'vr_session=']);
  assert.deepEqual((await call(signedIn.app, 'GET', '/api/auth/account/deletion')).body, {
    ok: true,
    graceDays: 7,
    rooms: []
  });
  assert.deepEqual((await call(signedIn.app, 'POST', '/api/auth/login-alerts/a1/confirm')).body, {
    ok: true,
    resolution: 'confirmed'
  });
});

test('deletion cookie delivery changes only for a well-formed native user agent, never authorization', async (t) => {
  const cases: Array<[string, boolean]> = [
    ['VoiceRoom-Android/0.1.0', false],
    ['Mozilla/5.0 (Linux; Android 14) Chrome/140.0', true],
    ['VoiceRoom-Android/', true],
    ['VoiceRoom-Android/0.1', true],
    ['VoiceRoom-Android/0.1.0-beta', true],
    ['VoiceRoom-Android/not-a-version', true]
  ];
  for (const [userAgent, clearsCookie] of cases) {
    const headers = { 'user-agent': userAgent };
    const { app, seen } = routeApp(t, {}, { session: SIGNED_IN });
    const scheduled = await app.inject({
      method: 'POST',
      url: '/api/auth/account/deletion',
      headers,
      payload: { currentPassword: 'password' }
    });
    assert.equal(scheduled.statusCode, 200);
    assert.equal(scheduled.headers['set-cookie'], clearsCookie ? 'vr_session=' : undefined, userAgent);
    assert.deepEqual(seen.requestDeletion, ['user-1', 'password', app.log]);

    const anonymous = routeApp(t);
    const denied = await anonymous.app.inject({
      method: 'POST',
      url: '/api/auth/account/deletion',
      headers,
      payload: { currentPassword: 'password' }
    });
    assert.equal(denied.statusCode, 401, `${userAgent} cannot authenticate`);
    assert.equal(denied.headers['set-cookie'], undefined);
    assert.equal(anonymous.seen.requestDeletion, undefined);
  }
});

test('account refusals keep their texts', async (t) => {
  const cases: Array<[Answers<AccountService>, Method, string, number, string]> = [
    [{ updateProfile: { status: 'not_found' } }, 'POST', '/api/auth/profile', 404, 'Аккаунт не найден'],
    [
      { changePassword: { status: 'invalid_new_password' } },
      'POST',
      '/api/auth/password',
      400,
      'Пароль должен быть не короче 8 символов'
    ],
    [{ changePassword: { status: 'not_found' } }, 'POST', '/api/auth/password', 404, 'Аккаунт не найден'],
    [{ changePassword: { status: 'invalid_password' } }, 'POST', '/api/auth/password', 400, 'Неверный текущий пароль'],
    [{ generateRecoveryCodes: { status: 'not_found' } }, 'POST', '/api/auth/recovery-codes', 404, 'Аккаунт не найден'],
    [
      { generateRecoveryCodes: { status: 'invalid_password' } },
      'POST',
      '/api/auth/recovery-codes',
      400,
      'Неверный пароль'
    ],
    [
      { snoozeRecoveryCodesReminder: { status: 'not_found' } },
      'POST',
      '/api/auth/recovery-codes/reminder/snooze',
      404,
      'Аккаунт не найден'
    ],
    [
      { revokeSession: { status: 'current_session' } },
      'DELETE',
      '/api/auth/sessions/pub-1',
      400,
      'Чтобы завершить этот сеанс, выйдите из аккаунта'
    ],
    [{ revokeSession: { status: 'not_found' } }, 'DELETE', '/api/auth/sessions/x', 404, 'Сеанс не найден'],
    [{ markAppPromptSeen: { status: 'not_found' } }, 'POST', '/api/auth/app-prompt/seen', 404, 'Аккаунт не найден'],
    [{ hideFeedbackCard: { status: 'not_found' } }, 'POST', '/api/auth/feedback-card/hidden', 404, 'Аккаунт не найден'],
    [
      { resolveLoginAlert: { status: 'not_found' } },
      'POST',
      '/api/auth/login-alerts/x/deny',
      404,
      'Вход не найден или на него уже ответили'
    ],
    [
      { deletionPreview: { status: 'unavailable' } },
      'GET',
      '/api/auth/account/deletion',
      503,
      'Удаление аккаунта сейчас недоступно'
    ],
    [
      { requestDeletion: { status: 'unavailable' } },
      'POST',
      '/api/auth/account/deletion',
      503,
      'Удаление аккаунта сейчас недоступно'
    ],
    [{ requestDeletion: { status: 'invalid_password' } }, 'POST', '/api/auth/account/deletion', 400, 'Неверный пароль'],
    [{ requestDeletion: { status: 'not_found' } }, 'POST', '/api/auth/account/deletion', 404, 'Аккаунт не найден']
  ];
  for (const [outcome, method, url, status, error] of cases) {
    const response = await call(
      routeApp(t, outcome, { session: SIGNED_IN }).app,
      method,
      url,
      method === 'POST' ? {} : undefined
    );
    assert.deepEqual([response.status, response.body.error], [status, error], JSON.stringify(outcome));
  }
  const again = await call(
    routeApp(t, { requestDeletion: { status: 'already_requested', deletionScheduledFor: 8 } }, { session: SIGNED_IN })
      .app,
    'POST',
    '/api/auth/account/deletion',
    {}
  );
  assert.deepEqual(again.body, {
    ok: false,
    error: 'Аккаунт уже ожидает удаления',
    code: 'account_deletion_pending',
    deletionScheduledFor: 8
  });
  const off = await call(
    routeApp(t, {}, { session: SIGNED_IN, deletionAvailable: false }).app,
    'POST',
    '/api/auth/account/deletion',
    {}
  );
  assert.equal(off.status, 503);
  for (const [prefix, url] of [
    ['password:', '/api/auth/password'],
    ['recovery-codes:', '/api/auth/recovery-codes'],
    ['account-deletion:', '/api/auth/account/deletion']
  ] as const) {
    const response = await call(routeApp(t, {}, { session: SIGNED_IN, limited: [prefix] }).app, 'POST', url, {});
    assert.equal(response.status, 429, url);
  }
});

test('the official account manages no password, recovery codes or sessions', async (t) => {
  const official = { ...SIGNED_IN, user: storedUser({ id: OFFICIAL_ACCOUNT_ID, login: 'voiceroom' }) };
  const { app } = routeApp(t, {}, { session: official });
  const refused: Array<[Method, string, object | undefined]> = [
    ['POST', '/api/auth/password', { currentPassword: 'x', newPassword: 'password456' }],
    ['POST', '/api/auth/recovery-codes', { currentPassword: 'x' }],
    ['POST', '/api/auth/recovery-codes/reminder/snooze', undefined],
    ['GET', '/api/auth/sessions', undefined],
    ['POST', '/api/auth/sessions/revoke-others', undefined],
    ['DELETE', '/api/auth/sessions/pub-2', undefined]
  ];
  for (const [method, url, payload] of refused) {
    const answer = await call(app, method, url, payload);
    assert.equal(answer.status, 403, url);
    assert.equal(answer.body.code, 'official_account', url);
  }
  // Everything else answers it like any account.
  assert.equal((await call(app, 'GET', '/api/auth/security')).status, 200);
});
