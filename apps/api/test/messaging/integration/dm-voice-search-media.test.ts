import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { SignedIn } from '@voiceroom/shared/contracts/account';
import { AttachmentAnswer } from '@voiceroom/shared/contracts/media';
import {
  ConversationList,
  DirectHistoryPage,
  DirectMediaPage,
  DirectMessageAnswer,
  DirectSearchPage
} from '@voiceroom/shared/contracts/messages';
import { createApiRuntime } from '../../../src/app/api-runtime.ts';
import { kyselyOn } from '../../../src/platform/db/kysely.ts';
import { createTestDatabase } from '../../db-harness.ts';
import { acceptFirstFriendRequest, cookieFrom, sendFriendRequest, socketDir } from '../../fakes/server-process.ts';
import { checked } from '../../helpers/checked.ts';

const skip = !process.env.TEST_DATABASE_URL;
const WEBM = Buffer.concat([Buffer.from('\x1a\x45\xdf\xa3\x9fB\x82\x84webm', 'latin1'), Buffer.alloc(100, 7)]);
const MP4 = Buffer.concat([Buffer.from('\0\0\0\x1cftypiso5', 'latin1'), Buffer.alloc(20, 1)]);
const OGG = Buffer.concat([Buffer.from('OggS\0\x02', 'latin1'), Buffer.alloc(20, 2)]);
const voice = { durationMs: 4_200, peaks: [0, 50, 100] };

test('voice messages, message search and conversation photos over the API', { skip }, async (t) => {
  const { databaseUrl, pool, cleanup } = await createTestDatabase(t);
  const { dir: socketRoot, socketPath } = socketDir('vr-dm-mobile-');
  const storageDir = await fs.mkdtemp(path.join(os.tmpdir(), 'vr-dm-mobile-media-'));
  const db = kyselyOn(pool);
  const runtime = createApiRuntime({
    env: {
      NODE_ENV: 'test',
      MEDIA_STORAGE_DIR: storageDir,
      AUTH_RATE_LIMIT: '0',
      DM_RATE_LIMIT: '0',
      FRIEND_SEARCH_RATE_LIMIT: '40'
    }
  });
  runtime.services.connect({ databaseUrl });
  const app = runtime.createApp();
  t.after(async () => {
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
    const cookie = cookieFrom(response.cookies.map(({ name, value }) => `${name}=${value}`));
    return { id: user.id, cookie };
  }
  const alice = await account('alice');
  const bob = await account('bob');
  const carol = await account('carol');
  await sendFriendRequest(socketPath, alice.cookie, 'bob');
  await acceptFirstFriendRequest(socketPath, bob.cookie);

  const get = (url: string, cookie = alice.cookie, extra: Record<string, string> = {}) =>
    app.inject({ url, headers: { cookie, ...extra } });
  const assertFailure = (response: { statusCode: number; json(): unknown }, status: number, code: string) => {
    assert.equal(response.statusCode, status, JSON.stringify(response.json()));
    assert.partialDeepStrictEqual(response.json(), { ok: false, code });
  };
  const slot = (data: Record<string, unknown>) =>
    app.inject({
      method: 'POST',
      url: '/api/media/attachments',
      headers: { cookie: alice.cookie },
      payload: { context: 'dm', kind: 'file', clientRequestId: randomUUID(), bytes: 200, ...data }
    });
  // Multipart, as the web client uploads.
  const put = (id: string, content: Buffer) => {
    const boundary = `vr-${randomUUID()}`;
    const head = `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="recording"\r\n`;
    return app.inject({
      method: 'PUT',
      url: `/api/media/attachments/${id}/content`,
      headers: { cookie: alice.cookie, 'content-type': `multipart/form-data; boundary=${boundary}` },
      payload: Buffer.concat([
        Buffer.from(`${head}Content-Type: application/octet-stream\r\n\r\n`),
        content,
        Buffer.from(`\r\n--${boundary}--\r\n`)
      ])
    });
  };
  async function uploaded(data: Record<string, unknown>, content: Buffer) {
    const reserved = await slot(data);
    assert.equal(reserved.statusCode, 201, reserved.body);
    const done = await put(checked(AttachmentAnswer, reserved.json()).attachment.id, content);
    assert.equal(done.statusCode, 200, done.body);
    return checked(AttachmentAnswer, done.json()).attachment;
  }
  const send = (payload: Record<string, unknown>) =>
    app.inject({
      method: 'POST',
      url: `/api/dm/${bob.id}`,
      headers: { cookie: alice.cookie },
      payload: { idempotencyKey: randomUUID(), ...payload }
    });
  async function sent(payload: Record<string, unknown>) {
    const response = await send(payload);
    assert.equal(response.statusCode, 201, response.body);
    return checked(DirectMessageAnswer, response.json()).message;
  }
  const lastMessage = async () =>
    checked(ConversationList, (await get('/api/dm/conversations', bob.cookie)).json()).conversations[0]?.lastMessage;

  await t.test('invalid voice uploads are refused', async () => {
    const claim = { mimeType: 'audio/webm' };
    for (const bad of [
      { durationMs: 0, peaks: [1] },
      { durationMs: 600_001, peaks: [1] },
      { durationMs: 5, peaks: [] },
      { durationMs: 5, peaks: [101] },
      { durationMs: 5, peaks: [1.5] },
      { durationMs: 5, peaks: Array.from({ length: 65 }, () => 1) }
    ]) {
      assertFailure(await slot({ ...claim, voice: bad }), 400, 'media_error');
    }
    assertFailure(await slot({ ...claim, voice, kind: 'image' }), 400, 'media_error');
    assertFailure(await slot({ ...claim, voice, context: 'room' }), 400, 'media_context_invalid');
    assertFailure(await slot({ mimeType: 'audio/mpeg', voice }), 415, 'media_type_unsupported');
    assertFailure(await slot({ voice }), 415, 'media_type_unsupported');
    const mismatch = checked(AttachmentAnswer, (await slot({ ...claim, voice })).json()).attachment;
    assertFailure(await put(mismatch.id, OGG), 415, 'media_type_mismatch');
    const status = await get(`/api/media/attachments/${mismatch.id}`);
    assert.equal(checked(AttachmentAnswer, status.json()).attachment.state, 'failed');
  });

  let voiceId = '';
  let voiceMessageId = '';
  await t.test('a voice message is sent, previewed and quoted', async () => {
    for (const [mimeType, content, extension] of [
      ['audio/mp4;codecs=mp4a.40.2', MP4, 'm4a'],
      ['audio/ogg', OGG, 'ogg']
    ] as const) {
      const other = await uploaded({ mimeType, voice }, content);
      assert.deepEqual(
        [other.mimeType, other.name, other.voice],
        [mimeType.split(';')[0], `voice.${extension}`, voice]
      );
    }
    const draft = await uploaded({ mimeType: 'audio/webm;codecs=opus', voice }, WEBM);
    assert.deepEqual([draft.kind, draft.state, draft.mimeType, draft.voice], ['file', 'ready', 'audio/webm', voice]);
    voiceId = draft.id;
    const plain = await uploaded({ mimeType: 'audio/webm', name: 'song.webm' }, WEBM);
    assert.equal(plain.voice, undefined);

    assertFailure(await send({ attachmentIds: [voiceId, plain.id] }), 400, 'invalid_attachments');
    const message = await sent({ attachmentIds: [voiceId] });
    voiceMessageId = message.id;
    assert.deepEqual(message.attachments?.[0]?.voice, voice);
    assert.equal(message.attachments?.[0]?.url, `/api/media/attachments/${voiceId}/file`);
    assert.partialDeepStrictEqual(await lastMessage(), { kind: 'attachment', preview: '', voice: true });
    assert.equal((await lastMessage())?.fileName, undefined);

    const reply = await sent({ text: 'ответ', replyTo: { messageId: message.id } });
    assert.equal(reply.replyPreview?.voice, true);
    assert.equal((await lastMessage())?.voice, undefined);
    const history = checked(DirectHistoryPage, (await get(`/api/dm/${bob.id}/history`)).json());
    assert.equal(history.messages.at(-1)?.replyPreview?.voice, true);
    assert.deepEqual(history.messages.at(-2)?.attachments?.[0]?.voice, voice);

    // Messages without voice keep their old shape.
    const file = await sent({ attachmentIds: [plain.id] });
    assert.equal('voice' in (file.attachments?.[0] ?? {}), false);
    assert.partialDeepStrictEqual(await lastMessage(), { kind: 'attachment', fileName: 'song.webm' });
    const download = await get(`/api/media/attachments/${plain.id}/file`, bob.cookie, { range: 'bytes=0-1' });
    assert.equal(download.statusCode, 200);
    assert.equal(download.headers['content-type'], 'application/octet-stream');
    assert.match(String(download.headers['content-disposition']), /^attachment;/);
    assert.equal(download.headers['accept-ranges'], undefined);
    assert.equal(download.rawPayload.length, WEBM.length);
  });

  await t.test('a voice message plays inline with byte ranges', async () => {
    const url = `/api/media/attachments/${voiceId}/file`;
    const full = await get(url, bob.cookie);
    assert.equal(full.statusCode, 200);
    assert.ok(full.rawPayload.equals(WEBM));
    assert.partialDeepStrictEqual(full.headers, {
      'content-type': 'audio/webm',
      'content-disposition': 'inline; filename="voice.webm"',
      'accept-ranges': 'bytes',
      'content-length': String(WEBM.length),
      'x-content-type-options': 'nosniff'
    });
    for (const [range, start, end] of [
      ['bytes=0-1', 0, 1],
      ['bytes=10-', 10, WEBM.length - 1],
      ['bytes=-5', WEBM.length - 5, WEBM.length - 1]
    ] as const) {
      const part = await get(url, bob.cookie, { range });
      assert.equal(part.statusCode, 206, range);
      assert.equal(part.headers['content-range'], `bytes ${start}-${end}/${WEBM.length}`);
      assert.equal(part.headers['content-length'], String(end - start + 1));
      assert.equal(part.headers['content-type'], 'audio/webm');
      assert.ok(part.rawPayload.equals(WEBM.subarray(start, end + 1)));
    }
    const beyond = await get(url, bob.cookie, { range: `bytes=${WEBM.length}-` });
    assert.equal(beyond.statusCode, 416);
    assert.equal(beyond.headers['content-range'], `bytes */${WEBM.length}`);
    assert.equal(beyond.rawPayload.length, 0);
    const stale = await get(url, bob.cookie, { range: 'bytes=0-1', 'if-range': '"other"' });
    assert.equal(stale.statusCode, 200);
    assert.equal((await get(url, carol.cookie, { range: 'bytes=0-1' })).statusCode, 404);

    const removed = await app.inject({
      method: 'DELETE',
      url: `/api/dm/${bob.id}/messages/${voiceMessageId}`,
      headers: { cookie: alice.cookie }
    });
    assert.equal(removed.statusCode, 200, removed.body);
    assert.equal((await get(url, bob.cookie)).statusCode, 404);
  });

  const search = (query: Record<string, string>, cookie = alice.cookie) =>
    get(`/api/dm/search?${new URLSearchParams(query).toString()}`, cookie);
  async function found(query: Record<string, string>, cookie = alice.cookie) {
    const response = await search(query, cookie);
    assert.equal(response.statusCode, 200, response.body);
    return checked(DirectSearchPage, response.json());
  }

  await t.test('search covers only live messages of the viewer', async () => {
    const hello = await sent({ text: 'Привет, Ёжик!' });
    const percent = await sent({ text: 'скидка 100% и a_b c\\d' });
    await sent({ text: 'скидка 1000 и axb' });
    const gone = await sent({ text: 'удаляемое сообщение' });
    await app.inject({
      method: 'DELETE',
      url: `/api/dm/${bob.id}/messages/${gone.id}`,
      headers: { cookie: alice.cookie }
    });
    await db
      .insertInto('direct_messages')
      .values({
        id: randomUUID(),
        sender_id: bob.id,
        recipient_id: carol.id,
        body: 'привет другому',
        metadata: '{}'
      })
      .execute();

    const mine = await found({ q: '  пРИВЕТ ' });
    assert.deepEqual(
      mine.items.map(({ messageId, fromMe, snippet, peer }) => [messageId, fromMe, snippet, peer.id]),
      [[hello.id, true, 'Привет, Ёжик!', bob.id]]
    );
    assert.equal(mine.nextCursor, null);
    assert.equal((await found({ q: 'ёЖИК' }, bob.cookie)).items[0]?.fromMe, false);
    assert.equal((await found({ q: 'привет' }, carol.cookie)).items.length, 1);
    for (const q of ['0%', 'a_b', 'c\\d']) {
      assert.deepEqual(
        (await found({ q })).items.map((item) => item.messageId),
        [percent.id],
        q
      );
    }
    assert.deepEqual((await found({ q: 'удаляемое' })).items, []);
    assert.deepEqual((await found({ q: 'привет', peerId: carol.id })).items, []);
    assert.equal((await found({ q: 'привет', peerId: bob.id })).items.length, 1);
    assertFailure(await search({ q: ' п ' }), 400, 'invalid_request');
    assertFailure(await search({ q: 'п'.repeat(101) }), 400, 'invalid_request');
    assertFailure(await search({ q: 'привет', peerId: 'nope' }), 404, 'thread_not_found');
    assert.equal((await app.inject({ url: '/api/dm/search?q=привет' })).statusCode, 401);

    // Deleting the conversation removes it from search.
    const before = await found({ q: 'привет' }, bob.cookie);
    assert.equal(before.items.length, 2);
  });

  await t.test('search pages newest first', async () => {
    // Pairs of messages share an instant, so the id breaks the tie across pages.
    const rows = Array.from({ length: 33 }, (_, index) => ({
      id: randomUUID(),
      sender_id: index % 2 ? bob.id : alice.id,
      recipient_id: index % 2 ? alice.id : bob.id,
      body: `страница ${index}`,
      metadata: '{}',
      created_at: new Date(Date.UTC(2026, 0, 1, 0, Math.floor(index / 2)))
    }));
    await db.insertInto('direct_messages').values(rows).execute();
    const first = await found({ q: 'страница' });
    assert.equal(first.items.length, 30);
    assert.ok(first.nextCursor);
    const second = await found({ q: 'страница', cursor: first.nextCursor });
    assert.equal(second.items.length, 3);
    assert.equal(second.nextCursor, null);
    const all = [...first.items, ...second.items];
    assert.equal(new Set(all.map((item) => item.messageId)).size, 33);
    assert.deepEqual(
      all.map((item) => item.createdAt),
      all.map((item) => item.createdAt).toSorted((a, b) => b - a)
    );
    assertFailure(await search({ q: 'другое', cursor: first.nextCursor }), 400, 'invalid_cursor');
    assertFailure(await search({ q: 'страница', cursor: first.nextCursor }, bob.cookie), 400, 'invalid_cursor');

    const around = await get(`/api/dm/${bob.id}/history?mode=around&messageId=${second.items[0]?.messageId}&limit=5`);
    assert.equal(around.statusCode, 200, around.body);
    assert.ok(
      checked(DirectHistoryPage, around.json()).messages.some((item) => item.id === second.items[0]?.messageId)
    );
  });

  await t.test('conversation photos are paged newest first', async () => {
    const photos: Array<{ messageId: string; order: number }> = [];
    for (let index = 0; index < 9; index += 1) {
      const messageId = randomUUID();
      await db
        .insertInto('direct_messages')
        .values({
          id: messageId,
          sender_id: alice.id,
          recipient_id: bob.id,
          body: '',
          metadata: '{}',
          created_at: new Date(Date.UTC(2026, 1, 1, 0, index)),
          // The newest is deleted and must not show.
          deleted_at: index === 8 ? new Date() : null
        })
        .execute();
      for (let order = 0; order < 4; order += 1) {
        await db
          .insertInto('message_attachments')
          .values({
            id: randomUUID(),
            owner_id: alice.id,
            context: 'dm',
            state: 'ready',
            direct_message_id: messageId,
            attachment_order: order,
            bound_at: new Date(),
            uploaded_at: new Date(),
            ready_at: new Date(),
            mime_type: 'image/png',
            original_bytes: 10,
            processed_bytes: 5,
            preview_bytes: 2,
            width: 2,
            height: 2,
            original_storage_key: `${messageId}/${order}/original`,
            processed_storage_key: `${messageId}/${order}/processed`,
            preview_storage_key: `${messageId}/${order}/preview`,
            metadata: '{}'
          })
          .execute();
      }
      if (index < 8) photos.unshift(...[0, 1, 2, 3].map((order) => ({ messageId, order })));
    }
    const page = async (query = '', cookie = alice.cookie, peer = bob.id) => {
      const response = await get(`/api/dm/${peer}/media${query}`, cookie);
      assert.equal(response.statusCode, 200, response.body);
      return checked(DirectMediaPage, response.json());
    };
    const first = await page();
    assert.equal(first.items.length, 30);
    assert.ok(first.nextCursor);
    const second = await page(`?cursor=${encodeURIComponent(first.nextCursor)}`);
    assert.equal(second.nextCursor, null);
    assert.deepEqual(
      [...first.items, ...second.items].map(({ messageId, attachment }) => ({ messageId, order: attachment.order })),
      photos
    );
    assert.match(first.items[0]?.attachment.url ?? '', /\/preview$/);
    assert.equal((await page('', bob.cookie, alice.id)).items.length, 30);
    // Carol's own thread with Bob holds none of Alice's photos; a stranger Bob refuses has no thread.
    assert.deepEqual((await page('', carol.cookie)).items, []);
    const dave = await account('dave');
    await db.updateTable('users').set({ messages_from: 'friends' }).where('id', '=', bob.id).execute();
    assertFailure(await get(`/api/dm/${bob.id}/media`, dave.cookie), 403, 'thread_forbidden');
    assertFailure(await get(`/api/dm/${bob.id}/media?cursor=nonsense`), 400, 'invalid_cursor');

    const removed = await app.inject({ method: 'DELETE', url: `/api/dm/${bob.id}`, headers: { cookie: alice.cookie } });
    assert.equal(removed.statusCode, 204, removed.body);
    assert.deepEqual((await found({ q: 'страница' }, bob.cookie)).items, []);
  });

  await t.test('search is rate limited per account', async () => {
    let limited: Awaited<ReturnType<typeof search>> | undefined;
    for (let attempt = 0; attempt < 45 && !limited; attempt += 1) {
      const response = await search({ q: 'привет' });
      if (response.statusCode === 429) limited = response;
    }
    assert.ok(limited);
    assertFailure(limited, 429, 'rate_limited');
    assert.ok(limited.headers['retry-after']);
    assert.equal((await search({ q: 'привет' }, carol.cookie)).statusCode, 200);
  });
});
