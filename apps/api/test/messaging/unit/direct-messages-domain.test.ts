// Branch-by-branch proofs for direct messages (domains/messaging/direct-*):
// the service on fake stores and the routes on a bare Fastify app. The dm
// HTTP and realtime suites cover the database.

import test, { type TestContext } from 'node:test';
import { DomainError } from '../../../src/platform/http/domain-error.ts';
import assert from 'node:assert/strict';
import fastify, { type FastifyInstance } from 'fastify';

import {
  cleanDmText,
  createDirectMessagesService,
  type DirectMessage,
  type DirectMessageStore,
  type DirectMessagesDeps,
  type DirectMessagesService,
  type SendInput
} from '../../../src/domains/messaging/direct-messages.service.ts';
import { registerDirectMessageRoutes } from '../../../src/domains/messaging/direct-messages.routes.ts';
import type { ApiContext } from '../../../src/app/context.ts';
import {
  createMessageReadService,
  type MessageReadRepository
} from '../../../src/domains/messaging/message-read.service.ts';
import { createCursorCodec } from '../../../src/platform/cursor-codec.ts';
import { registerHttpKit } from '../../../src/platform/http/http-kit.ts';
import type pg from 'pg';
import { fake, storedUser, directMessage, publicUser, storedDirectMessage } from '../../fakes/index.ts';
import { defined } from '../../helpers/assert-defined.ts';
import { recordingService, type Answers } from '../../helpers/recording-service.ts';

const ME = storedUser({ id: 'user-1', login: 'alice', displayName: 'Alice' });
const PEER = '22222222-2222-4222-8222-222222222222';
const UUID_A = '11111111-1111-4111-8111-111111111111';

test('DM text preserves Markdown whitespace and caps at 2000 characters', () => {
  const markdown = '  a \t b \n\n\n c ';
  assert.equal(cleanDmText(markdown.replaceAll('\n', '\r\n')), markdown);
  assert.equal(cleanDmText('x'.repeat(2100)).length, 2000);
  assert.equal(cleanDmText(' \t\n'), '');
  assert.equal(cleanDmText(null), '');
});

type HarnessOptions = {
  messages?: Record<string, DirectMessage>;
  readCount?: number;
  inviteAnswered?: boolean;
  deleteResult?: unknown;
  editResult?: null;
  delivery?: false;
  replay?: boolean;
  /** The message the replayed ledger entry holds; a stored message by default. */
  replayed?: unknown;
  readError?: Error;
  readService?: ReturnType<DirectMessagesDeps['readService']>;
  friends?: boolean;
  blocked?: boolean;
  noPeer?: boolean;
  deleted?: boolean;
  roomExists?: boolean;
  rate?: { allowed: boolean; retryAfterSeconds: number };
  media?: null;
  directEmit?: boolean;
  replyTargetGone?: boolean;
  officialRefusal?: Error;
};

// The stores hand the unit-of-work callbacks a transaction marker, not a client.
const transactions = new Map<unknown, string>();
function transactionMarker(name: string) {
  const client = fake<Pick<pg.PoolClient, 'query'>>({});
  transactions.set(client, name);
  return client;
}

function harness(options: HarnessOptions = {}) {
  const calls = {
    lockedIn: '',
    events: new Array<unknown[]>(),
    recipients: new Array<string>(),
    previews: new Array<boolean>(),
    bound: new Array<unknown>(),
    outbox: new Array<unknown>(),
    completed: new Array<string>(),
    expired: new Array<unknown[]>(),
    sent: new Array<Parameters<DirectMessageStore['sendMessage']>[0]>(),
    limiterKeys: new Array<string>(),
    supportFrom: new Array<string>(),
    afterSend: new Array<string>(),
    pairs: new Array<string>(),
    reservedBy: new Array<unknown>()
  };
  const messages = options.messages || {};
  const stored = (messageId: string) => {
    const message = messages[messageId];
    assert.ok(message);
    return message;
  };
  const direct: DirectMessageStore = {
    async listConversations() {
      return [];
    },
    async listThread() {
      return [
        directMessage({ id: 'm1', senderId: 'user-1', recipientId: PEER }),
        directMessage({ id: 'm2', senderId: PEER, recipientId: 'user-1', replyTo: { messageId: 'm1' } })
      ];
    },
    async markRead() {
      return { count: options.readCount ?? 1 };
    },
    async sendMessage(input) {
      calls.sent.push(input);
      if (input.beforeUnitOfWork) {
        const before = await input.beforeUnitOfWork(transactionMarker('before'));
        if (before?.replay) return { ...before.message, idempotencyReplay: true };
      }
      const inserted = directMessage({
        id: 'dm-new',
        senderId: input.senderId,
        recipientId: input.recipientId,
        body: input.body
      });
      if (input.unitOfWork) await input.unitOfWork(transactionMarker('insert'), inserted);
      return inserted;
    },
    async getMessage(_userId, _peerId, messageId) {
      return messages[messageId] || null;
    },
    async respondInvite({ messageId, status }) {
      if (options.inviteAnswered) return null;
      const message = stored(messageId);
      return {
        ...message,
        invite: { roomId: '', roomName: '', expiresAt: null, ...message.invite, status }
      };
    },
    async softDeleteMessage() {
      return options.deleteResult ?? true;
    },
    async editMessage({ messageId, body, authorize }) {
      authorize(null);
      return options.editResult === null ? null : { ...stored(messageId), body };
    }
  };
  const delivery: ReturnType<DirectMessagesDeps['delivery']> =
    options.delivery === false
      ? null
      : {
          idempotency: {
            async reserve(_client, input) {
              calls.reservedBy.push(input.actorId);
              return options.replay
                ? {
                    kind: 'replay',
                    ledgerKey: 'ledger-1',
                    response: {
                      messageId: 'old',
                      statusCode: 201,
                      body: {
                        message:
                          options.replayed ??
                          storedDirectMessage('old', {
                            senderId: 'user-1',
                            recipientId: PEER,
                            replyTo: { messageId: 'm1' }
                          })
                      }
                    }
                  }
                : { kind: 'reserved', ledgerKey: 'ledger-1' };
            },
            async complete(_client, key) {
              calls.completed.push(key);
            }
          },
          outbox: {
            async enqueue(_client, event) {
              calls.outbox.push(event.type);
            }
          }
        };
  const service = createDirectMessagesService({
    messages: () => ({ direct }),
    readService: () =>
      options.readService ?? {
        async advanceDm(input) {
          if (options.readError) throw options.readError;
          return { cursor: input.cursor, readThrough: 3 };
        }
      },
    contactStatus: async (_userId, peerId) => ({
      peer: publicUser(peerId),
      canRead: options.friends ?? true,
      canMessage: options.friends ?? true,
      messageReason: options.friends === false ? 'friends_only' : 'allowed',
      isFriend: options.friends ?? true,
      canCall: true
    }),
    authorizeMessage: async () => {
      if (options.friends === false) throw new DomainError('messages_closed', 403, 'Messages closed');
      if (options.blocked) throw new DomainError('relationship_blocked', 403, 'Blocked');
      if (options.deleted) throw new DomainError('account_deleted', 403, 'Deleted');
      return { startedAsStrangers: false, refusal: null };
    },
    recordPairMessage: async (_client, sender, recipient) => {
      calls.pairs.push(`${sender}->${recipient}`);
    },
    afterDirectMessage: async (_client, message) => {
      calls.afterSend.push(message.id);
    },
    officialAccountId: 'official',
    authorizeOfficialReply: async () => options.officialRefusal ?? null,
    authorizeOfficialAlert: async () => options.officialRefusal ?? null,
    officialAccountMessaged: (sender) => {
      calls.supportFrom.push(sender.id);
    },
    authorizeMessageEdit: () => {},
    invalidateTyping: () => {},
    findUser: async (userId) =>
      options.noPeer
        ? null
        : storedUser({
            id: userId,
            login: 'bob',
            deletedAt: options.deleted ? 1 : null,
            passwordHash: 'x',
            desktopAppSeenAt: 10
          }),
    isDmMuted: async () => true,
    roomExists: async () => options.roomExists ?? true,
    expireRoomInvitations: async (senderId, roomId) => {
      calls.expired.push([senderId, roomId]);
    },
    limiter: {
      check: (key) => {
        calls.limiterKeys.push(key);
        return options.rate || { allowed: true, retryAfterSeconds: 0 };
      }
    },
    media: () =>
      options.media === null
        ? null
        : {
            attachments: {
              async bindReady(input) {
                calls.bound.push(input.attachmentIds);
              },
              // Deleting runs on the real store; the DB suite covers it.
              async listForMessage() {
                return [];
              },
              async markDeleted() {
                return null;
              },
              // Marking a voice message listened runs on the real store too.
              async findById() {
                return null;
              },
              async markListened() {
                return false;
              }
            },
            jobs: {
              async enqueue() {
                return null;
              }
            }
          },
    replies: () => ({
      async lockDirectTarget(input) {
        calls.lockedIn = transactions.get(input.client) ?? '';
        if (options.replyTargetGone) return null;
        return {
          id: 'm1',
          senderId: 'user-2',
          recipientId: 'user-1',
          name: 'Bob',
          body: 'target',
          createdAt: Date.now(),
          deletedAt: null,
          metadata: null,
          invite: null,
          replyTo: undefined
        };
      }
    }),
    delivery: () => delivery,
    projectMedia: async (context, message) => ({ ...message, attachments: [] }),
    projectReply: async (context, message) => (message.replyTo ? { ...message, replyPreview: QUOTE } : message),
    directEmit: options.directEmit ?? true,
    broadcastDirectMessage: async ({ senderId, recipientId }, type = 'dm-message') => {
      calls.events.push([recipientId, type], [senderId, type]);
      return true;
    },
    notifyUser: (userId, event) => calls.events.push([userId, event.type]),
    notifyRecipient: async (recipientId) => {
      calls.recipients.push(recipientId);
    },
    scheduleLinkPreview: (input) => calls.previews.push(Boolean(input.edited))
  });
  return { calls, service };
}

test('the thread requires read permission and marks the thread read', async () => {
  await assert.rejects(harness({ friends: false }).service.thread(ME, PEER), { code: 'messages_closed' });
  assert.equal((await harness({ noPeer: true }).service.thread(ME, PEER)).status, 'user_not_found');
  const { calls, service } = harness();
  const listed = await service.thread(ME, PEER);
  assert.equal(listed.status, 'listed');
  assert.equal(Object.keys(listed.peer ?? {}).includes('passwordHash'), false);
  assert.equal(Object.keys(listed.peer ?? {}).includes('hasUsedDesktopApp'), false);
  assert.equal(listed.muted, true);
  assert.deepEqual(
    listed.messages.map((m) => Boolean(m.replyPreview)),
    [false, true]
  );
  assert.deepEqual(calls.events, [[PEER, 'dm-read']]);
  const quiet = harness({ readCount: 0 });
  await quiet.service.thread(ME, PEER);
  assert.deepEqual(quiet.calls.events, []);
});

const sendBase: SendInput = {
  text: 'hi https://example.com',
  attachmentIds: undefined,
  replyTo: undefined,
  replyToMessageId: '',
  idempotencyKey: ''
};

test('send validates input and authorizes inside the write transaction', async () => {
  const cases: Array<[HarnessOptions, Partial<SendInput>, string]> = [
    [{ rate: { allowed: false, retryAfterSeconds: 3 } }, {}, 'rate_limited'],
    [{}, { attachmentIds: 'x' }, 'invalid_attachments'],
    [{}, { replyTo: {} }, 'reply_unavailable'],
    [{}, { text: '  ' }, 'empty'],
    [{ media: null }, { attachmentIds: [UUID_A] }, 'media_unavailable']
  ];
  for (const [options, input, status] of cases) {
    assert.equal(
      (await harness(options).service.send(ME, PEER, { ...sendBase, ...input })).status,
      status,
      JSON.stringify(input)
    );
  }
  await assert.rejects(harness({ friends: false }).service.send(ME, PEER, sendBase), { code: 'messages_closed' });
  await assert.rejects(harness({ blocked: true }).service.send(ME, PEER, sendBase), { code: 'relationship_blocked' });
  await assert.rejects(harness({ deleted: true }).service.send(ME, PEER, sendBase), { code: 'account_deleted' });
  const limited = await harness({ rate: { allowed: false, retryAfterSeconds: 0 } }).service.send(ME, PEER, sendBase);
  assert.ok('retryAfterSeconds' in limited);
  assert.equal(limited.retryAfterSeconds, 0);
});

test('a send binds attachments, locks the reply and records delivery in one unit of work', async () => {
  const { calls, service } = harness();
  const sent = await service.send(ME, PEER, {
    ...sendBase,
    attachmentIds: [UUID_A],
    replyTo: { messageId: UUID_A },
    replyToMessageId: UUID_A,
    idempotencyKey: 'idem-key-1'
  });
  assert.equal(sent.status, 'sent');
  assert.equal(calls.lockedIn, 'insert', 'the reply target is locked in the transaction that inserts the message');
  assert.ok(sent.message.replyPreview);
  assert.deepEqual(calls.bound, [[UUID_A]]);
  assert.deepEqual(calls.outbox, ['message.created']);
  assert.deepEqual(calls.completed, ['ledger-1']);
  assert.deepEqual(calls.events, [
    [PEER, 'dm-message'],
    ['user-1', 'dm-message']
  ]);
  assert.deepEqual(calls.recipients, [PEER]);
  assert.deepEqual(calls.previews, [false]);

  const plain = harness({ delivery: false });
  await plain.service.send(ME, PEER, sendBase);
  assert.equal(typeof plain.calls.sent[0]?.unitOfWork, 'function');
  assert.equal(typeof plain.calls.sent[0]?.beforeUnitOfWork, 'function');

  const relayed = harness({ directEmit: false });
  await relayed.service.send(ME, PEER, sendBase);
  assert.deepEqual([relayed.calls.events, relayed.calls.recipients, relayed.calls.previews], [[], [], [false]]);
});

test('a reply target that vanishes during the send is refused as reply_unavailable', async () => {
  const { service } = harness({ replyTargetGone: true });
  await assert.rejects(
    service.send(ME, PEER, { ...sendBase, replyTo: { messageId: UUID_A }, replyToMessageId: UUID_A }),
    { code: 'reply_unavailable', statusCode: 409 }
  );
});

test('an idempotent replay answers the stored message without delivering again', async () => {
  const { calls, service } = harness({ replay: true });
  const replay = await service.send(ME, PEER, { ...sendBase, idempotencyKey: 'idem-key-1' });
  assert.ok('message' in replay);
  assert.equal(replay.message.id, 'old');
  assert.deepEqual(replay.message.replyPreview, QUOTE);
  assert.deepEqual([calls.events, calls.previews], [[], []]);
});

test('a replayed ledger entry that is not a whole stored message is refused, not answered', async () => {
  const { calls, service } = harness({
    replay: true,
    replayed: { id: 'old', senderId: 'user-1', recipientId: PEER, replyTo: { messageId: 'm1' } }
  });
  await assert.rejects(
    service.send(ME, PEER, { ...sendBase, idempotencyKey: 'idem-key-1' }),
    /The idempotent replay holds no direct message/
  );
  assert.deepEqual([calls.events, calls.previews], [[], []]);
});

const invite = directMessage({
  id: 'inv',
  senderId: PEER,
  recipientId: 'user-1',
  invite: { roomId: 'room-1', roomName: 'Room', status: 'pending', expiresAt: null }
});
const QUOTE = { messageId: 'm1', deleted: false, text: 'hi' };
const mine = directMessage({ id: 'mine', senderId: 'user-1', recipientId: PEER });
const theirs = directMessage({ id: 'theirs', senderId: PEER, recipientId: 'user-1' });
const myInvite = directMessage({
  id: 'my-inv',
  senderId: 'user-1',
  recipientId: PEER,
  invite: { roomId: 'room-1', roomName: 'Room', status: 'pending', expiresAt: null }
});
const messages: Record<string, DirectMessage> = {
  inv: invite,
  mine,
  theirs,
  'my-inv': myInvite,
  plain: directMessage({ id: 'plain', senderId: PEER, recipientId: 'user-1' })
};

test('answering a room invitation', async () => {
  assert.equal(
    (await harness({ messages }).service.respondInvite(ME, PEER, 'missing', 'accepted')).status,
    'not_found'
  );
  assert.equal((await harness({ messages }).service.respondInvite(ME, PEER, 'plain', 'accepted')).status, 'not_found');
  assert.equal(
    (await harness({ messages }).service.respondInvite(ME, PEER, 'my-inv', 'accepted')).status,
    'not_invited'
  );
  const gone = harness({ messages, roomExists: false });
  assert.equal((await gone.service.respondInvite(ME, PEER, 'inv', 'accepted')).status, 'room_gone');
  assert.deepEqual(gone.calls.expired, [[PEER, 'room-1']]);
  assert.equal(
    (await harness({ messages, roomExists: false }).service.respondInvite(ME, PEER, 'inv', 'declined')).status,
    'answered'
  );
  assert.equal(
    (await harness({ messages, inviteAnswered: true }).service.respondInvite(ME, PEER, 'inv', 'accepted')).status,
    'already_answered'
  );
  const { calls, service } = harness({ messages });
  const answered = await service.respondInvite(ME, PEER, 'inv', 'accepted');
  assert.ok('message' in answered);
  assert.equal(answered.message.invite?.status, 'accepted');
  // The answered invitation goes out through the fenced fan-out: recipient, then sender.
  assert.deepEqual(calls.events, [
    ['user-1', 'dm.message.edited'],
    [PEER, 'dm.message.edited']
  ]);
});

test('marking read by cursor or up to now', async () => {
  const cursor = harness();
  assert.deepEqual(await cursor.service.markRead('user-1', PEER, 'c1'), {
    status: 'read',
    result: { cursor: 'c1', readThrough: 3 }
  });
  assert.deepEqual(cursor.calls.events, [[PEER, 'dm-read']]);
  assert.deepEqual(await harness().service.markRead('user-1', PEER, ''), { status: 'read', result: { count: 1 } });
  const nothing = harness({ readCount: 0 });
  await nothing.service.markRead('user-1', PEER, undefined);
  assert.deepEqual(nothing.calls.events, []);
  // A failed cursor read is not turned into an outcome: the error reaches the
  // central handler, which knows a refused cursor from a server failure.
  const stale = Object.assign(new Error('Stale'), { statusCode: 409, code: 'invalid_cursor' });
  const refused = harness({ readError: stale });
  await assert.rejects(refused.service.markRead('u', PEER, 'c'), stale);
  assert.deepEqual(refused.calls.events, []);
});

test('delete and edit belong to the sender', async () => {
  assert.equal((await harness({ messages }).service.remove('user-1', PEER, 'missing')).status, 'not_found');
  assert.equal((await harness({ messages }).service.remove('user-1', PEER, 'theirs')).status, 'not_sender');
  assert.equal(
    (await harness({ messages, deleteResult: false }).service.remove('user-1', PEER, 'mine')).status,
    'not_found'
  );
  const removed = harness({ messages });
  assert.equal((await removed.service.remove('user-1', PEER, 'mine')).status, 'deleted');
  assert.deepEqual(removed.calls.events, [
    [PEER, 'dm.message.deleted'],
    ['user-1', 'dm.message.deleted']
  ]);

  assert.equal((await harness({ messages }).service.edit('user-1', PEER, 'mine', ' ')).status, 'empty');
  assert.equal((await harness({ messages }).service.edit('user-1', PEER, 'missing', 'x')).status, 'not_found');
  assert.equal((await harness({ messages }).service.edit('user-1', PEER, 'theirs', 'x')).status, 'not_sender');
  assert.equal((await harness({ messages }).service.edit('user-1', PEER, 'my-inv', 'x')).status, 'invitation');
  assert.equal(
    (
      await harness({ messages, rate: { allowed: false, retryAfterSeconds: 2 } }).service.edit(
        'user-1',
        PEER,
        'mine',
        'x'
      )
    ).status,
    'rate_limited'
  );
  assert.equal(
    (await harness({ messages, editResult: null }).service.edit('user-1', PEER, 'mine', 'x')).status,
    'not_found'
  );
  const edited = harness({ messages });
  const edit = await edited.service.edit('user-1', PEER, 'mine', 'new');
  assert.ok('message' in edit);
  assert.equal(edit.message.body, 'new');
  assert.deepEqual(edited.calls.previews, [true]);
  assert.deepEqual(edited.calls.events, [
    [PEER, 'dm.message.edited'],
    ['user-1', 'dm.message.edited']
  ]);
});

// --- routes ------------------------------------------------------------------------

function routeApp(
  t: TestContext,
  outcomes: Answers<DirectMessagesService> = {},
  { signedIn = true }: { signedIn?: boolean } = {}
) {
  const app = fastify();
  registerHttpKit(app, { securityHeaders: () => ({}), recordRequest() {}, logRequest() {}, logHandlerFailure() {} });
  const { service, seen } = recordingService<DirectMessagesService>({
    thread: {
      status: 'listed',
      peer: publicUser(PEER),
      messages: [],
      muted: false,
      isFriend: true,
      canMessage: true,
      messageReason: 'allowed',
      canCall: true
    },
    send: {
      status: 'sent',
      message: directMessage({ id: 'm', senderId: 'user-1', recipientId: PEER })
    },
    respondInvite: { status: 'answered', message: invite },
    markRead: { status: 'read', result: { count: 2 } },
    remove: { status: 'deleted' },
    edit: {
      status: 'edited',
      message: directMessage({ id: 'm', senderId: 'user-1', recipientId: PEER, body: 'e' })
    },
    ...outcomes
  });
  registerDirectMessageRoutes(
    app,
    {
      logger: fake<ApiContext['logger']>(),
      clientIp: () => 'ip',
      resolveSession: async () => (signedIn ? { user: ME } : null),
      hashIp: (ip: string) => ip
    },
    service,
    async () => {}
  );
  t.after(() => app.close());
  return { app, seen };
}

type Body = { ok?: boolean; error?: string } & Record<string, unknown>;

type Method = 'GET' | 'POST' | 'PATCH' | 'DELETE';

async function call(
  app: FastifyInstance,
  method: Method,
  url: string,
  payload?: object,
  headers: Record<string, string> = {}
) {
  const response = await app.inject({
    method,
    url,
    headers,
    ...(payload === undefined ? {} : { payload })
  });
  return { status: response.statusCode, body: response.json<Body>(), retryAfter: response.headers['retry-after'] };
}

type Route = [Method, string, object?];

const ROUTES: Route[] = [
  ['GET', `/api/dm/${PEER}`],
  ['POST', `/api/dm/${PEER}`, { text: 'hi' }],
  ['POST', `/api/dm/${PEER}/invites/${UUID_A}/respond`, { action: 'accept' }],
  ['POST', `/api/dm/${PEER}/read`, {}],
  ['PATCH', `/api/dm/${PEER}/messages/${UUID_A}`, { text: 'e' }],
  ['DELETE', `/api/dm/${PEER}/messages/${UUID_A}`]
];

test('every DM route needs a session, a valid peer and answers', async (t) => {
  const anonymous = routeApp(t, {}, { signedIn: false }).app;
  const { app, seen } = routeApp(t);
  for (const [method, url, payload] of ROUTES) {
    assert.equal((await call(anonymous, method, url, payload)).status, 401, url);
    assert.equal((await call(app, method, url.replace(PEER, 'bad'), payload)).status, 404, url);
    const answered = await call(app, method, url, payload);
    assert.ok([200, 201].includes(answered.status), url);
  }
  assert.equal((await call(app, 'GET', '/api/dm/user-1')).status, 404);
  assert.equal((await call(app, 'POST', '/api/dm/user-1', {})).status, 404);
  await call(
    app,
    'POST',
    `/api/dm/${PEER}`,
    { text: 'hi', replyTo: { messageId: UUID_A } },
    { 'idempotency-key': 'header-key-1' }
  );
  const [, , sent] = defined(seen.send, 'the send call');
  assert.deepEqual([sent.replyToMessageId, sent.idempotencyKey], [UUID_A, 'header-key-1']);
  await call(app, 'POST', `/api/dm/${PEER}/invites/${UUID_A}/respond`, { action: 'decline' });
  assert.equal(seen.respondInvite?.[3], 'declined');
  assert.deepEqual((await call(app, 'POST', `/api/dm/${PEER}/read`, { cursor: 'c' })).body, { ok: true, count: 2 });
  assert.deepEqual((await call(app, 'DELETE', `/api/dm/${PEER}/messages/${UUID_A}`)).body, { ok: true, deleted: true });
});

test('DM refusals keep their texts and codes', async (t) => {
  const post: Route = ['POST', `/api/dm/${PEER}`, { text: 'x' }];
  const cases: Array<[Answers<DirectMessagesService>, Route, number, string]> = [
    [{ thread: { status: 'user_not_found' } }, ['GET', `/api/dm/${PEER}`], 404, 'Пользователь не найден'],
    [{ send: { status: 'invalid_attachments' } }, post, 400, 'Invalid attachments'],
    [{ send: { status: 'reply_unavailable' } }, post, 409, 'Reply target is unavailable'],
    [{ send: { status: 'empty' } }, post, 400, 'Пустое сообщение'],
    [{ send: { status: 'media_unavailable' } }, post, 503, 'Media uploads are unavailable'],
    [
      { send: { status: 'rate_limited', retryAfterSeconds: 5 } },
      post,
      429,
      'Слишком много сообщений, попробуйте позже'
    ],
    [{}, ['POST', `/api/dm/${PEER}/invites/${UUID_A}/respond`, { action: 'maybe' }], 400, 'Неверное действие'],
    [
      { respondInvite: { status: 'not_found' } },
      ['POST', `/api/dm/${PEER}/invites/${UUID_A}/respond`, { action: 'accept' }],
      404,
      'Приглашение не найдено'
    ],
    [
      { respondInvite: { status: 'not_invited' } },
      ['POST', `/api/dm/${PEER}/invites/${UUID_A}/respond`, { action: 'accept' }],
      403,
      'Отвечать может только приглашённый'
    ],
    [
      { respondInvite: { status: 'room_gone' } },
      ['POST', `/api/dm/${PEER}/invites/${UUID_A}/respond`, { action: 'accept' }],
      410,
      'Комната больше не существует'
    ],
    [
      { respondInvite: { status: 'already_answered' } },
      ['POST', `/api/dm/${PEER}/invites/${UUID_A}/respond`, { action: 'accept' }],
      409,
      'Приглашение уже обработано'
    ],
    [{ edit: { status: 'empty' } }, ['PATCH', `/api/dm/${PEER}/messages/${UUID_A}`, {}], 400, 'Пустое сообщение'],
    [
      { edit: { status: 'not_found' } },
      ['PATCH', `/api/dm/${PEER}/messages/${UUID_A}`, {}],
      404,
      'Сообщение не найдено'
    ],
    [
      { edit: { status: 'not_sender' } },
      ['PATCH', `/api/dm/${PEER}/messages/${UUID_A}`, {}],
      403,
      'Можно редактировать только свои сообщения'
    ],
    [
      { edit: { status: 'invitation' } },
      ['PATCH', `/api/dm/${PEER}/messages/${UUID_A}`, {}],
      403,
      'Приглашение нельзя редактировать'
    ],
    [
      { edit: { status: 'rate_limited', retryAfterSeconds: 5 } },
      ['PATCH', `/api/dm/${PEER}/messages/${UUID_A}`, {}],
      429,
      'Слишком много сообщений, попробуйте позже'
    ],
    [
      { remove: { status: 'not_found' } },
      ['DELETE', `/api/dm/${PEER}/messages/${UUID_A}`],
      404,
      'Сообщение не найдено'
    ],
    [
      { remove: { status: 'not_sender' } },
      ['DELETE', `/api/dm/${PEER}/messages/${UUID_A}`],
      403,
      'Можно удалять только свои сообщения'
    ]
  ];
  for (const [outcome, [method, url, payload], status, error] of cases) {
    const response = await call(routeApp(t, outcome).app, method, url, payload);
    assert.deepEqual([response.status, response.body.error], [status, error], JSON.stringify(outcome));
  }
  const limited = await call(routeApp(t, { send: { status: 'rate_limited', retryAfterSeconds: 5 } }).app, ...post);
  assert.deepEqual([limited.retryAfter, limited.body.retryAfterSeconds], ['5', 5]);
});

test('a failing DM read store answers 500 without its text; a bad cursor still answers 400', async (t) => {
  const codec = createCursorCodec({ keys: ['m'.repeat(32)] });
  const participants = [ME.id, PEER].sort().join(':');
  const cursor = codec.encode({
    purpose: 'dm-read',
    context: `dm:${participants}`,
    tuple: { createdAtMicros: '9', id: 'm9' }
  });
  // What pg throws when the read table is unreachable: no statusCode, and a
  // message that names the schema.
  const storeDown = Object.assign(new Error('relation "dm_read_states" does not exist'), { code: '42P01' });
  const failures: unknown[] = [];
  const app = fastify();
  registerHttpKit(app, {
    securityHeaders: () => ({}),
    recordRequest() {},
    logRequest() {},
    logHandlerFailure: (_request, _route, error) => failures.push(error)
  });
  const { service } = harness({
    readService: createMessageReadService({
      authorizeRoomRead: async () => false,
      cursorCodec: codec,
      repository: fake<MessageReadRepository>({
        async advanceDm() {
          throw storeDown;
        }
      })
    })
  });
  registerDirectMessageRoutes(
    app,
    {
      logger: fake<ApiContext['logger']>(),
      clientIp: () => 'ip',
      resolveSession: async () => ({ user: ME }),
      hashIp: (ip: string) => ip
    },
    service,
    async () => {}
  );
  t.after(() => app.close());

  const down = await call(app, 'POST', `/api/dm/${PEER}/read`, { cursor });
  assert.deepEqual(
    [down.status, down.body],
    [500, { ok: false, error: 'Internal server error', code: 'internal_error' }]
  );
  assert.deepEqual(failures, [storeDown], 'the central handler logs the store failure');

  const bad = await call(app, 'POST', `/api/dm/${PEER}/read`, { cursor: 'not-a-cursor' });
  assert.deepEqual(
    [bad.status, bad.body],
    [400, { ok: false, error: 'Invalid read cursor', code: 'invalid_read_cursor' }]
  );
});

test('a person send runs the injected after-send hook inside the unit of work', async () => {
  const { calls, service } = harness();
  assert.equal((await service.send(ME, PEER, sendBase)).status, 'sent');
  assert.deepEqual(calls.afterSend, ['dm-new']);
  assert.deepEqual(calls.pairs, [`user-1->${PEER}`]);
});

test('staff answer as the official account: limited per staff member, authorized, delivered like any DM', async () => {
  const limited = harness({ rate: { allowed: false, retryAfterSeconds: 4 } });
  const refused = await limited.service.sendAsOfficial({ staffId: 'staff-1', recipientId: PEER, body: 'hi' });
  assert.deepEqual(refused, { status: 'rate_limited', retryAfterSeconds: 4 });
  assert.deepEqual(limited.calls.limiterKeys, ['staff:staff-1']);
  assert.equal(
    (await harness().service.sendAsOfficial({ staffId: 'staff-1', recipientId: PEER, body: '  ' })).status,
    'empty'
  );
  assert.equal(
    (await harness({ noPeer: true }).service.sendAsOfficial({ staffId: 'staff-1', recipientId: PEER, body: 'hi' }))
      .status,
    'official_missing'
  );
  await assert.rejects(
    harness({ officialRefusal: new DomainError('support_conversation_deleted', 409, 'gone') }).service.sendAsOfficial({
      staffId: 'staff-1',
      recipientId: PEER,
      body: 'hi'
    }),
    { code: 'support_conversation_deleted' }
  );

  const { calls, service } = harness();
  const replied = new Array<string>();
  const sent = await service.sendAsOfficial({
    staffId: 'staff-1',
    recipientId: PEER,
    body: 'Thanks for the log',
    afterInsert: async (_client, inserted) => {
      replied.push(inserted.id);
    }
  });
  assert.equal(sent.status, 'sent');
  assert.ok('message' in sent);
  assert.equal(sent.message.senderId, 'official');
  assert.equal(JSON.stringify(sent.message).includes('staff-1'), false);
  assert.deepEqual(replied, ['dm-new']);
  assert.deepEqual(calls.afterSend, []);
  assert.deepEqual(calls.pairs, [`official->${PEER}`]);
  assert.deepEqual(calls.recipients, [PEER]);
  assert.deepEqual(calls.outbox, ['message.created']);
  assert.equal(calls.sent[0]?.senderId, 'official');

  const quiet = harness({ directEmit: false });
  assert.equal(
    (await quiet.service.sendAsOfficial({ staffId: 'staff-1', recipientId: PEER, body: 'hi' })).status,
    'sent'
  );
  assert.deepEqual(quiet.calls.recipients, []);
});

test('a message to the official account is delivered live but builds no notification for it', async () => {
  const { calls, service } = harness();
  assert.equal((await service.send(ME, 'official', sendBase)).status, 'sent');
  assert.deepEqual(calls.events, [
    ['official', 'dm-message'],
    ['user-1', 'dm-message']
  ]);
  assert.deepEqual(calls.recipients, []);
  assert.equal((await service.send(ME, PEER, sendBase)).status, 'sent');
  assert.deepEqual(calls.recipients, [PEER]);
});

test('a staff answer keys its Idempotency-Key to the staff member; a replay is not delivered again', async () => {
  const fresh = harness();
  const sent = await fresh.service.sendAsOfficial({
    staffId: 'staff-1',
    recipientId: PEER,
    body: 'hi',
    idempotencyKey: 'reply-key-1'
  });
  assert.equal(sent.status, 'sent');
  assert.deepEqual(fresh.calls.reservedBy, ['staff:staff-1']);
  assert.deepEqual(fresh.calls.completed, ['ledger-1']);

  const replayed = storedDirectMessage('old', { senderId: 'official', recipientId: PEER });
  const { calls, service } = harness({ replay: true, replayed });
  const replay = await service.sendAsOfficial({
    staffId: 'staff-1',
    recipientId: PEER,
    body: 'hi',
    idempotencyKey: 'reply-key-1',
    afterInsert: async () => {
      throw new Error('a replay stores nothing');
    }
  });
  assert.ok('message' in replay);
  assert.equal(replay.message.id, 'old');
  assert.deepEqual([calls.events, calls.recipients, calls.previews, calls.outbox], [[], [], [], []]);
});

test('VoiceRoom alerts staff with an ordinary DM: no rate limit, no link preview, refused for a gone account', async () => {
  const alert = { recipientId: PEER, body: 'Новое сообщение https://admin.example/support' };
  assert.equal((await harness().service.notifyAsOfficial({ ...alert, body: '  ' })).status, 'empty');
  assert.equal((await harness({ noPeer: true }).service.notifyAsOfficial(alert)).status, 'official_missing');
  const gone = harness({ officialRefusal: new DomainError('account_deleted', 403, 'gone') });
  await assert.rejects(gone.service.notifyAsOfficial(alert), { code: 'account_deleted' });
  assert.deepEqual(gone.calls.recipients, []);

  const { calls, service } = harness({ rate: { allowed: false, retryAfterSeconds: 4 } });
  assert.equal((await service.notifyAsOfficial(alert)).status, 'sent');
  assert.equal(calls.sent[0]?.senderId, 'official');
  assert.deepEqual(calls.pairs, [`official->${PEER}`]);
  assert.deepEqual(calls.outbox, ['message.created']);
  assert.deepEqual(calls.recipients, [PEER]);
  assert.deepEqual([calls.limiterKeys, calls.previews], [[], []]);

  const quiet = harness({ directEmit: false });
  assert.equal((await quiet.service.notifyAsOfficial(alert)).status, 'sent');
  assert.deepEqual(quiet.calls.recipients, []);
});

test('a new message to the official account is reported once; a replay and other chats are not', async () => {
  const { calls, service } = harness();
  await service.send(ME, PEER, sendBase);
  assert.deepEqual(calls.supportFrom, []);
  await service.send(ME, 'official', sendBase);
  assert.deepEqual(calls.supportFrom, ['user-1']);

  const replay = harness({ replay: true });
  await replay.service.send(ME, 'official', { ...sendBase, idempotencyKey: 'key-1' });
  assert.deepEqual(replay.calls.supportFrom, []);
});
