import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { SignedIn } from '@voiceroom/shared/contracts/account';
import { AttachmentAnswer } from '@voiceroom/shared/contracts/media';
import {
  DirectHistoryPage,
  DirectMessageAnswer,
  DirectThread,
  type Attachment
} from '@voiceroom/shared/contracts/messages';
import { createApiRuntime } from '../../../src/app/api-runtime.ts';
import { kyselyOn } from '../../../src/platform/db/kysely.ts';
import { createTestDatabase } from '../../db-harness.ts';
import { acceptFirstFriendRequest, cookieFrom, sendFriendRequest, socketDir } from '../../fakes/server-process.ts';
import { checked } from '../../helpers/checked.ts';
import { openWs, waitForWsType, type WsSession } from '../../ws-harness.ts';

const skip = !process.env.TEST_DATABASE_URL;
const WEBM = Buffer.concat([Buffer.from('\x1a\x45\xdf\xa3\x9fB\x82\x84webm', 'latin1'), Buffer.alloc(100, 7)]);
const voice = { durationMs: 4_200, peaks: [0, 50, 100] };

test('the recipient of a voice message marks it as listened', { skip }, async (t) => {
  const { databaseUrl, pool, cleanup } = await createTestDatabase(t);
  const { dir: socketRoot, socketPath } = socketDir('vr-dm-listened-');
  const storageDir = await fs.mkdtemp(path.join(os.tmpdir(), 'vr-dm-listened-media-'));
  const db = kyselyOn(pool);
  const runtime = createApiRuntime({
    env: { NODE_ENV: 'test', MEDIA_STORAGE_DIR: storageDir, AUTH_RATE_LIMIT: '0', DM_RATE_LIMIT: '0' }
  });
  runtime.services.connect({ databaseUrl });
  const app = runtime.createApp();
  const sessions: WsSession[] = [];
  t.after(async () => {
    for (const session of sessions) session.ws.terminate();
    await app.close();
    await runtime.closeStores();
    await cleanup();
    await fs.rm(storageDir, { recursive: true, force: true });
    await fs.rm(socketRoot, { recursive: true, force: true });
  });
  await app.listen({ path: socketPath });

  async function account(login: string) {
    const response = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { login, displayName: login, password: 'password123', passwordConfirm: 'password123' }
    });
    assert.equal(response.statusCode, 201, response.body);
    const { user } = checked(SignedIn, response.json());
    return { id: user.id, cookie: cookieFrom(response.cookies.map(({ name, value }) => `${name}=${value}`)) };
  }
  const alice = await account('alice');
  const bob = await account('bob');
  const carol = await account('carol');
  await sendFriendRequest(socketPath, alice.cookie, 'bob');
  await acceptFirstFriendRequest(socketPath, bob.cookie);
  await sendFriendRequest(socketPath, carol.cookie, 'bob');
  await acceptFirstFriendRequest(socketPath, bob.cookie);

  async function connect(cookie: string) {
    const session = openWs(socketPath, { cookie });
    sessions.push(session);
    await session.ready;
    return session;
  }
  // Two devices each: the mark reaches every one of them.
  const senderSockets = [await connect(alice.cookie), await connect(alice.cookie)];
  const recipientSockets = [await connect(bob.cookie), await connect(bob.cookie)];
  const strangerSocket = await connect(carol.cookie);

  async function uploaded(data: Record<string, unknown>) {
    const reserved = await app.inject({
      method: 'POST',
      url: '/api/media/attachments',
      headers: { cookie: alice.cookie },
      payload: {
        context: 'dm',
        kind: 'file',
        clientRequestId: randomUUID(),
        bytes: 200,
        mimeType: 'audio/webm',
        ...data
      }
    });
    assert.equal(reserved.statusCode, 201, reserved.body);
    const { id } = checked(AttachmentAnswer, reserved.json()).attachment;
    const boundary = `vr-${randomUUID()}`;
    const done = await app.inject({
      method: 'PUT',
      url: `/api/media/attachments/${id}/content`,
      headers: { cookie: alice.cookie, 'content-type': `multipart/form-data; boundary=${boundary}` },
      payload: Buffer.concat([
        Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="recording"\r\n\r\n`),
        WEBM,
        Buffer.from(`\r\n--${boundary}--\r\n`)
      ])
    });
    assert.equal(done.statusCode, 200, done.body);
    return id;
  }
  async function send(payload: Record<string, unknown>) {
    const response = await app.inject({
      method: 'POST',
      url: `/api/dm/${bob.id}`,
      headers: { cookie: alice.cookie },
      payload: { idempotencyKey: randomUUID(), ...payload }
    });
    assert.equal(response.statusCode, 201, response.body);
    return checked(DirectMessageAnswer, response.json()).message;
  }
  async function sentVoice() {
    const attachmentId = await uploaded({ voice });
    const message = await send({ attachmentIds: [attachmentId] });
    return { attachmentId, messageId: message.id, message };
  }
  const listen = (peerId: string, attachmentId: string, cookie?: string) =>
    app.inject({
      method: 'POST',
      url: `/api/dm/${peerId}/voice/${attachmentId}/listened`,
      headers: cookie ? { cookie } : {}
    });
  const storedAt = async (attachmentId: string) =>
    (
      await db
        .selectFrom('message_attachments')
        .select('listened_at')
        .where('id', '=', attachmentId)
        .executeTakeFirstOrThrow()
    ).listened_at;
  // A later message reaches a socket after every event sent before it.
  async function listenedEvents(session: WsSession) {
    const marker = randomUUID();
    const [from, to] = session === strangerSocket ? [bob, carol] : [alice, bob];
    const response = await app.inject({
      method: 'POST',
      url: `/api/dm/${to.id}`,
      headers: { cookie: from.cookie },
      payload: { text: marker, idempotencyKey: randomUUID() }
    });
    assert.equal(response.statusCode, 201, response.body);
    await waitForWsType(session.frames, 'dm.message', (frame) => frame.payload.message.body === marker);
    return session.frames.flatMap((frame) => (frame.type === 'dm.voice.listened' ? [frame.payload] : []));
  }
  const listenedFlags = (attachments: Attachment[] | undefined) =>
    attachments?.map((attachment) => attachment.voiceListened);
  async function projected(messageId: string, cookie: string, peerId: string) {
    const get = async (url: string): Promise<unknown> => (await app.inject({ url, headers: { cookie } })).json();
    const history = checked(DirectHistoryPage, await get(`/api/dm/${peerId}/history`));
    const thread = checked(DirectThread, await get(`/api/dm/${peerId}`));
    return [history, thread].map((page) =>
      listenedFlags(page.messages.find((message) => message.id === messageId)?.attachments)
    );
  }

  const first = await sentVoice();

  await t.test('a new voice message is not listened, and only voice carries the mark', async () => {
    assert.deepEqual(listenedFlags(first.message.attachments), [false]);
    for (const session of [...senderSockets, ...recipientSockets]) {
      const frame = await waitForWsType(
        session.frames,
        'dm.message',
        (entry) => entry.payload.message.id === first.messageId
      );
      assert.deepEqual(listenedFlags(frame.payload.message.attachments), [false]);
    }
    assert.deepEqual(await projected(first.messageId, alice.cookie, bob.id), [[false], [false]]);
    assert.deepEqual(await projected(first.messageId, bob.cookie, alice.id), [[false], [false]]);
    const file = await send({ attachmentIds: [await uploaded({ name: 'song.webm' })] });
    assert.equal('voiceListened' in (file.attachments?.[0] ?? {}), false);
  });

  await t.test('nobody but the recipient can mark it, and every refusal looks the same', async () => {
    const plainId = await uploaded({ name: 'song.webm' });
    await send({ attachmentIds: [plainId] });
    const draftId = await uploaded({ voice });
    const refusals = {
      sender: await listen(bob.id, first.attachmentId, alice.cookie),
      stranger: await listen(alice.id, first.attachmentId, carol.cookie),
      'wrong peer': await listen(carol.id, first.attachmentId, bob.cookie),
      'own id as peer': await listen(bob.id, first.attachmentId, bob.cookie),
      'malformed peer': await listen('nope', first.attachmentId, bob.cookie),
      'non-voice': await listen(alice.id, plainId, bob.cookie),
      'unsent draft': await listen(alice.id, draftId, bob.cookie),
      'unknown id': await listen(alice.id, randomUUID(), bob.cookie),
      'malformed id': await listen(alice.id, 'nope', bob.cookie)
    };
    for (const [name, response] of Object.entries(refusals)) {
      assert.equal(response.statusCode, 404, name);
      assert.deepEqual(response.json(), refusals['unknown id'].json(), name);
    }
    assert.partialDeepStrictEqual(refusals['unknown id'].json(), { ok: false, code: 'message_not_found' });
    assert.equal((await listen(alice.id, first.attachmentId)).statusCode, 401);
    assert.equal(await storedAt(first.attachmentId), null);
    for (const session of [...senderSockets, ...recipientSockets, strangerSocket])
      assert.deepEqual(await listenedEvents(session), []);
  });

  await t.test('the first mark tells every device of both people, a repeat does nothing', async () => {
    const marked = await listen(alice.id, first.attachmentId, bob.cookie);
    assert.equal(marked.statusCode, 200, marked.body);
    assert.deepEqual(marked.json(), { ok: true });
    const at = await storedAt(first.attachmentId);
    assert.ok(at);
    const repeated = await listen(alice.id, first.attachmentId, bob.cookie);
    assert.deepEqual([repeated.statusCode, repeated.json()], [200, { ok: true }]);
    assert.deepEqual(await storedAt(first.attachmentId), at);

    const ids = { messageId: first.messageId, attachmentId: first.attachmentId };
    for (const session of senderSockets) assert.deepEqual(await listenedEvents(session), [{ peerId: bob.id, ...ids }]);
    for (const session of recipientSockets)
      assert.deepEqual(await listenedEvents(session), [{ peerId: alice.id, ...ids }]);
    assert.deepEqual(await listenedEvents(strangerSocket), []);
    assert.deepEqual(await projected(first.messageId, alice.cookie, bob.id), [[true], [true]]);
    assert.deepEqual(await projected(first.messageId, bob.cookie, alice.id), [[true], [true]]);
  });

  await t.test('concurrent marks send one event', async () => {
    const second = await sentVoice();
    const responses = await Promise.all(
      Array.from({ length: 6 }, () => listen(alice.id, second.attachmentId, bob.cookie))
    );
    assert.deepEqual(
      responses.map((response) => response.statusCode),
      [200, 200, 200, 200, 200, 200]
    );
    for (const session of [...senderSockets, ...recipientSockets]) {
      const events = await listenedEvents(session);
      assert.equal(events.filter((event) => event.attachmentId === second.attachmentId).length, 1);
    }
  });

  await t.test('the empty object a browser client sends is accepted', async () => {
    const third = await sentVoice();
    const response = await app.inject({
      method: 'POST',
      url: `/api/dm/${alice.id}/voice/${third.attachmentId}/listened`,
      headers: { cookie: bob.cookie },
      payload: {}
    });
    assert.equal(response.statusCode, 200, response.body);
    assert.notEqual(await storedAt(third.attachmentId), null);
  });

  await t.test('a deleted message cannot be marked', async () => {
    const gone = await sentVoice();
    const removed = await app.inject({
      method: 'DELETE',
      url: `/api/dm/${bob.id}/messages/${gone.messageId}`,
      headers: { cookie: alice.cookie }
    });
    assert.equal(removed.statusCode, 200, removed.body);
    const response = await listen(alice.id, gone.attachmentId, bob.cookie);
    assert.equal(response.statusCode, 404);
    assert.partialDeepStrictEqual(response.json(), { code: 'message_not_found' });
    assert.equal(await storedAt(gone.attachmentId), null);
  });
});
