import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import sharp from 'sharp';
import { Me, SignedIn } from '@voiceroom/shared/contracts/account';
import { AttachmentAnswer, CHAT_FILE_MAX_BYTES } from '@voiceroom/shared/contracts/media';
import { DirectMessageAnswer, RoomMessageAnswer } from '@voiceroom/shared/contracts/messages';
import { RoomCreated } from '@voiceroom/shared/contracts/rooms';
import { SupportThread } from '@voiceroom/shared/contracts/support';
import { OFFICIAL_ACCOUNT_ID } from '@voiceroom/shared/official-account';
import { parseServerFrame } from '@voiceroom/shared/realtime';
import { createApiRuntime } from '../../../src/app/api-runtime.ts';
import { createMediaReconciliationService } from '../../../src/domains/media/media-reconciliation.service.ts';
import { hashPassword } from '../../../src/lib/password.ts';
import { kyselyOn } from '../../../src/platform/db/kysely.ts';
import { createMediaProcessingWorker } from '../../../src/workers/media-processing.ts';
import { createTestDatabase } from '../../db-harness.ts';
import { acceptFirstFriendRequest, cookieFrom, sendFriendRequest, socketDir } from '../../fakes/server-process.ts';
import { checked } from '../../helpers/checked.ts';
import { staffCookie } from '../../staff-session.ts';

const skip = !process.env.TEST_DATABASE_URL;
const ROOT_ID = '00000000-0000-4000-8000-0000000000ad';

function multipart(name: string, mime: string, body: Buffer) {
  const boundary = `vr-${randomUUID()}`;
  return {
    payload: Buffer.concat([
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${name}"\r\nContent-Type: ${mime}\r\n\r\n`
      ),
      body,
      Buffer.from(`\r\n--${boundary}--\r\n`)
    ]),
    headers: { 'content-type': `multipart/form-data; boundary=${boundary}` }
  };
}

test('files upload, bind and download through the API with the existing visibility rules', { skip }, async (t) => {
  const { databaseUrl, pool, cleanup } = await createTestDatabase(t);
  const { dir: socketRoot, socketPath } = socketDir('vr-chat-files-http-');
  const storageDir = await fs.mkdtemp(path.join(os.tmpdir(), 'vr-chat-files-'));
  const db = kyselyOn(pool);
  const runtimes: Array<() => Promise<void>> = [];
  t.after(async () => {
    for (const close of runtimes) await close();
    await cleanup();
    await fs.rm(storageDir, { recursive: true, force: true });
    await fs.rm(socketRoot, { recursive: true, force: true });
  });
  function start(flag?: string) {
    const runtime = createApiRuntime({
      env: {
        NODE_ENV: 'test',
        MEDIA_STORAGE_DIR: storageDir,
        AUTH_RATE_LIMIT: '0',
        DM_RATE_LIMIT: '0',
        ROOM_CREATE_POW_DIFFICULTY: '0',
        PLATFORM_ADMIN_USER_IDS: ROOT_ID,
        ...(flag !== undefined && { CHAT_FILES_ENABLED: flag })
      }
    });
    runtime.services.connect({ databaseUrl });
    const app = runtime.createApp();
    runtimes.push(async () => {
      await app.close();
      await runtime.closeStores();
    });
    return { app, runtime };
  }
  const { app, runtime } = start('true');
  const disabled = start().app;
  await app.listen({ path: socketPath });

  async function account(login: string) {
    const response = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: {
        login,
        displayName: login,
        password: 'password123',
        passwordConfirm: 'password123'
      }
    });
    assert.equal(response.statusCode, 201);
    const { user } = checked(SignedIn, response.json());
    assert.equal(user.chatFiles, true);
    const cookie = cookieFrom(response.cookies.map(({ name, value }) => `${name}=${value}`));
    return { id: user.id, cookie };
  }
  const alice = await account('alice');
  const bob = await account('bob');
  const headers = { cookie: alice.cookie };
  for (const [server, expected] of [
    [app, true],
    [disabled, false]
  ] as const) {
    const me = await server.inject({ url: '/api/auth/me', headers });
    assert.equal(checked(Me, me.json()).user?.chatFiles, expected);
  }

  const slot = (
    data: { bytes: number; context?: string; kind?: string; name?: string; mimeType?: string },
    server = app
  ) =>
    server.inject({
      method: 'POST',
      url: '/api/media/attachments',
      headers,
      payload: {
        context: 'dm',
        kind: 'file',
        clientRequestId: randomUUID(),
        ...data
      }
    });
  const reserve = async (data: Parameters<typeof slot>[0]) => {
    const reserved = await slot(data);
    assert.equal(reserved.statusCode, 201, reserved.body);
    return checked(AttachmentAnswer, reserved.json()).attachment;
  };
  const upload = (id: string, name: string, mime: string, content: Buffer) => {
    const part = multipart(name, mime, content);
    return app.inject({
      method: 'PUT',
      url: `/api/media/attachments/${id}/content`,
      ...part,
      headers: { ...part.headers, ...headers }
    });
  };
  const download = (id: string, variant: string, cookie: string) =>
    app.inject({ url: `/api/media/attachments/${id}/${variant}`, headers: { cookie } });
  const send = (url: string, attachmentIds: string[], server = app) =>
    server.inject({ method: 'POST', url, headers, payload: { attachmentIds, idempotencyKey: randomUUID() } });
  const assertFailure = (response: { statusCode: number; json(): unknown }, status: number, code: string) => {
    assert.equal(response.statusCode, status, JSON.stringify(response.json()));
    assert.partialDeepStrictEqual(response.json(), { ok: false, code });
  };

  assertFailure(await slot({ bytes: 1 }, disabled), 415, 'media_type_unsupported');
  assertFailure(await slot({ bytes: CHAT_FILE_MAX_BYTES + 1 }), 413, 'media_too_large');
  assertFailure(await slot({ bytes: 0 }), 413, 'media_size_invalid');

  const openFiles = runtime.services.getMediaServices();
  assert.ok(openFiles);
  async function ready(
    context: string,
    name: string,
    mimeType: string | undefined,
    content: Buffer,
    multipartName = name
  ) {
    const draft = await reserve({ context, bytes: content.length, ...(mimeType && { name, mimeType }) });
    const result = await upload(
      draft.id,
      multipartName,
      mimeType ? 'application/octet-stream' : 'application/zip',
      content
    );
    assert.equal(result.statusCode, 200, result.body);
    const uploaded = checked(AttachmentAnswer, result.json()).attachment;
    assert.deepEqual(
      [
        uploaded.state,
        uploaded.kind,
        uploaded.name,
        uploaded.mimeType,
        uploaded.bytes,
        uploaded.width,
        uploaded.height
      ],
      ['ready', 'file', name, mimeType?.toLowerCase() ?? 'application/zip', content.length, null, null]
    );
    const status = await app.inject({ url: `/api/media/attachments/${draft.id}`, headers });
    assert.deepEqual(checked(AttachmentAnswer, status.json()).attachment, uploaded);
    return draft.id;
  }
  const archive = Buffer.alloc(CHAT_FILE_MAX_BYTES, 0x5a);
  const zip = await ready('room', 'archive.zip', undefined, archive);
  const exe = await ready('dm', 'photo.jpg.exe', 'application/octet-stream', Buffer.from([0x4d, 0x5a]));
  const pdfName = 'Документ "2026".pdf';
  const pdfBytes = Buffer.from('%PDF-1.4\n%%EOF');
  const pdf = await ready('dm', pdfName, 'Application/PDF', pdfBytes, 'transport.pdf');
  const html = Buffer.from('<p>download</p>');
  const htmlId = await ready('dm', 'page.html', 'text/html', html);

  const tooLarge = await reserve({ bytes: CHAT_FILE_MAX_BYTES });
  assertFailure(
    await upload(tooLarge.id, 'oversize.zip', 'application/zip', Buffer.alloc(CHAT_FILE_MAX_BYTES + 1)),
    413,
    'media_too_large'
  );
  const empty = await reserve({ bytes: 1 });
  assertFailure(await upload(empty.id, 'empty.zip', 'application/zip', Buffer.alloc(0)), 413, 'media_size_invalid');
  assert.equal((await download(zip, 'file', alice.cookie)).statusCode, 200);
  assert.equal((await download(zip, 'file', bob.cookie)).statusCode, 404);
  assert.equal((await download(zip, 'preview', alice.cookie)).statusCode, 404);
  assert.equal((await download(zip, 'processed', alice.cookie)).statusCode, 404);
  assert.equal(
    (await openFiles.attachments.quotaUsage(alice.id)).usedBytes,
    archive.length + 2 + pdfBytes.length + html.length
  );
  const jobs = await db.selectFrom('media_processing_jobs').select('id').execute();
  assert.deepEqual(jobs, []);
  const reconciled = await createMediaReconciliationService({
    attachmentRepository: openFiles.attachments,
    jobRepository: openFiles.jobs,
    storage: openFiles.storage
  }).reconcile();
  assert.deepEqual([reconciled.markedUnavailable, reconciled.processingJobsRecovered], [0, 0]);

  const room = await app.inject({
    method: 'POST',
    url: '/api/rooms',
    headers,
    payload: { isStatic: true, name: 'Files' }
  });
  assert.equal(room.statusCode, 201, room.body);
  const { roomId } = checked(RoomCreated, room.json());
  const chatUrl = `/api/rooms/${roomId}/chat`;
  const directUrl = `/api/dm/${OFFICIAL_ACCOUNT_ID}`;
  assertFailure(await send(chatUrl, [zip], disabled), 400, 'invalid_attachments');
  assertFailure(await send(directUrl, [exe], disabled), 400, 'invalid_attachments');

  const png = await sharp({ create: { width: 2, height: 2, channels: 3, background: '#123456' } })
    .png()
    .toBuffer();
  const image = await reserve({ bytes: png.length, context: 'room', kind: 'image' });
  assert.equal((await upload(image.id, 'image.png', 'image/png', png)).statusCode, 200);
  await createMediaProcessingWorker({
    attachmentRepository: openFiles.attachments,
    jobRepository: openFiles.jobs,
    pressureService: openFiles.pressure,
    storage: openFiles.storage
  }).runOnce();
  const roomSend = await send(chatUrl, [zip, image.id]);
  assert.equal(roomSend.statusCode, 201, roomSend.body);
  const roomMessage = checked(RoomMessageAnswer, roomSend.json()).message;
  assert.deepEqual(
    roomMessage.attachments.map(({ kind, order }) => [kind, order]),
    [
      ['file', 0],
      ['image', 1]
    ]
  );
  assert.ok(parseServerFrame({ type: 'room.chat.message', payload: { roomId, message: roomMessage } }).ok);
  const roomCopy = await download(zip, 'file', alice.cookie);
  assert.equal(roomCopy.statusCode, 200);
  assert.ok(roomCopy.rawPayload.equals(archive));
  assert.equal((await download(zip, 'file', bob.cookie)).statusCode, 404);
  assert.equal((await download(image.id, 'file', alice.cookie)).statusCode, 404);

  await sendFriendRequest(socketPath, alice.cookie, 'bob');
  await acceptFirstFriendRequest(socketPath, bob.cookie);
  const dm = await send(`/api/dm/${bob.id}`, [htmlId]);
  assert.equal(dm.statusCode, 201, dm.body);
  const message = checked(DirectMessageAnswer, dm.json()).message;
  assert.ok(parseServerFrame({ type: 'dm.message', payload: { message } }).ok);
  const downloaded = await download(htmlId, 'file', bob.cookie);
  assert.equal(downloaded.statusCode, 200);
  assert.deepEqual(downloaded.rawPayload, html);
  assert.equal(downloaded.headers['content-type'], 'application/octet-stream');
  assert.equal(downloaded.headers['content-security-policy'], "sandbox; default-src 'none'");
  assert.equal(downloaded.headers['x-content-type-options'], 'nosniff');
  assert.equal(downloaded.headers['cache-control'], 'private, no-cache');

  const toSupport = await send(directUrl, [pdf, exe]);
  assert.equal(toSupport.statusCode, 201, toSupport.body);
  await db
    .insertInto('users')
    .values({ id: ROOT_ID, login: 'root', display_name: 'Root', password_hash: await hashPassword('password123') })
    .execute();
  const signedIn = await app.inject({
    method: 'POST',
    url: '/api/auth/login',
    payload: { login: 'root', password: 'password123' }
  });
  const staff = await staffCookie(
    socketPath,
    cookieFrom(signedIn.cookies.map(({ name, value }) => `${name}=${value}`))
  );
  assert.ok(staff);
  const staffHeaders = { cookie: staff };
  const inbox = await app.inject({ url: `/api/admin/support/threads/${alice.id}`, headers: staffHeaders });
  const supportAttachment = checked(SupportThread, inbox.json()).messages.at(-1)?.attachments[0];
  assert.equal(supportAttachment?.kind, 'file');
  assert.equal(supportAttachment.name, pdfName);
  assert.equal(supportAttachment.mimeType, 'application/pdf');
  assert.ok(supportAttachment.url);
  const supportCopy = await app.inject({ url: supportAttachment.url, headers: staffHeaders });
  assert.equal(supportCopy.statusCode, 200);
  assert.equal(supportCopy.headers['content-type'], 'application/octet-stream');
  assert.equal(supportCopy.headers['cache-control'], 'private, no-store');
  const disposition = supportCopy.headers['content-disposition'];
  assert.equal(typeof disposition, 'string');
  const match = /^attachment; filename="[\x20-\x21\x23-\x5b\x5d-\x7e]+"; filename\*=UTF-8''(.+)$/.exec(
    disposition ?? ''
  );
  assert.ok(match?.[1]);
  assert.equal(decodeURIComponent(match[1]), pdfName);
  assert.equal((await download(pdf, 'file', bob.cookie)).statusCode, 404);
});
