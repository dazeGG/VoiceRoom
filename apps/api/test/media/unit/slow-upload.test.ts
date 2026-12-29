// The client sets the pace of an upload body, so receiving it must not hold a database connection.

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import test, { type TestContext } from 'node:test';
import type { Attachment, AttachmentRepository } from '../../../src/domains/media/attachment.repository.ts';
import type { MediaJobRepository } from '../../../src/domains/media/media-job.repository.ts';
import type { MediaPressureService } from '../../../src/domains/media/media-pressure.service.ts';
import type { MediaQuotaService } from '../../../src/domains/media/media-quota.service.ts';
import { createMediaService } from '../../../src/domains/media/media.service.ts';
import { createMediaStorage } from '../../../src/domains/media/storage.ts';
import { attachment, fake, fakeDb } from '../../fakes/index.ts';

const ID = '123e4567-e89b-42d3-a456-426614174000';
const tick = () => new Promise((resolve) => setTimeout(resolve, 20));

async function harness(t: TestContext, options: { uploadTimeoutMs?: number; lock?: () => void } = {}) {
  const root = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'voice-room-slow-upload-'));
  t.after(() => fs.promises.rm(root, { recursive: true, force: true }));
  const storage = createMediaStorage({ rootDir: root });
  const locks = { taken: 0 };
  let queue: Promise<unknown> = Promise.resolve();
  const failed: unknown[] = [];
  const rows = new Map<string, Attachment>();
  const slot = (id: string) =>
    rows.get(id) ??
    attachment({
      id,
      context: 'dm',
      state: 'pending',
      internalState: 'uploading',
      reservedBytes: 100,
      metadata: { kind: 'file' }
    });
  let accepted = 0;
  const { uploadTimeoutMs } = options;
  const service = createMediaService({
    attachmentRepository: fake<AttachmentRepository>({
      findById: async (id) => slot(id),
      async withAttachmentLock(_id, operation) {
        options.lock?.();
        locks.taken += 1;
        const run = queue.then(() => operation(fakeDb()));
        queue = run.catch(() => {});
        return run;
      },
      async markFileReady(id, { bytes }) {
        accepted += 1;
        rows.set(id, attachment({ ...slot(id), state: 'ready', internalState: 'ready', originalBytes: bytes }));
        return slot(id);
      },
      async markFailed(id, code) {
        failed.push(code);
        rows.set(id, attachment({ ...slot(id), state: 'failed', internalState: 'failed' }));
        return slot(id);
      }
    }),
    jobRepository: fake<MediaJobRepository>(),
    pressureService: fake<MediaPressureService>({ assertAcceptingUploads: async () => fake() }),
    quotaService: fake<MediaQuotaService>(),
    storage,
    ...(uploadTimeoutMs !== undefined && { uploadTimeoutMs })
  });
  const upload = (stream: PassThrough, ownerId = 'owner', id = ID) =>
    service.upload({ id, ownerId, stream, originalName: 'a.bin' });
  /** Opens a body that stays open, of a slot of its own. */
  const start = (ownerId: string) => {
    const body = new PassThrough();
    const id = crypto.randomUUID();
    rows.set(id, { ...slot(id), ownerId });
    return { body, result: upload(body, ownerId, id) };
  };
  const files = () => fs.promises.readdir(path.join(root, ID)).catch(() => []);
  return { upload, start, locks, failed, files, accepted: () => accepted };
}

test('a body that is still arriving takes no lock and no connection', async (t) => {
  const { upload, locks, files } = await harness(t);
  const body = new PassThrough();
  const result = upload(body);
  body.write('slow');
  await tick();
  assert.equal(locks.taken, 0);
  body.end(' file');
  assert.equal((await result)?.state, 'ready');
  assert.equal(locks.taken, 1);
  assert.deepEqual(await files(), ['original']);
});

test('a stalled body is dropped after the time limit and its slot fails', async (t) => {
  const { upload, failed, files } = await harness(t, { uploadTimeoutMs: 30 });
  const body = new PassThrough();
  // The limit may pass before anything reads the body.
  body.on('error', () => {});
  body.write('stalled');
  await assert.rejects(upload(body), { code: 'media_error', statusCode: 408 });
  assert.equal(body.destroyed, true);
  assert.deepEqual(failed, ['media_error']);
  assert.deepEqual(await files(), []);
});

test('an upload that breaks off does not harm the one accepted meanwhile', async (t) => {
  const { upload, failed, files } = await harness(t);
  const broken = new PassThrough();
  const first = upload(broken);
  broken.write('half');
  await tick();
  const retry = new PassThrough();
  const second = upload(retry);
  retry.end('whole');
  assert.equal((await second)?.state, 'ready');
  broken.destroy(new Error('connection lost'));
  await assert.rejects(first, /connection lost/);
  assert.deepEqual(failed, []);
  assert.deepEqual(await files(), ['original']);
});

const refused = { code: 'upload_rate_limited', statusCode: 429 };

test('one account receives a limited number of bodies at once and gets every place back', async (t) => {
  const { start } = await harness(t);
  for (let round = 0; round < 3; round += 1) {
    const open = Array.from({ length: 16 }, () => start('owner'));
    await tick();
    await assert.rejects(start('owner').result, refused);
    for (const { body } of open) body.end('done');
    for (const { result } of open) assert.equal((await result)?.state, 'ready');
  }
});

test('a few accounts cannot take every place, and all of them together have a limit', async (t) => {
  const { start } = await harness(t);
  const open = ['first', 'second'].flatMap((owner) => Array.from({ length: 16 }, () => start(owner)));
  await tick();
  for (let account = 0; account < 16; account += 1) {
    open.push(start(`other-${account}`), start(`other-${account}`));
    await tick();
    if (account === 0) await assert.rejects(start('other-0').result, refused);
  }
  assert.equal(open.length, 64);
  await assert.rejects(start('late').result, refused);
  for (const { body } of open) body.end('done');
  await Promise.all(open.map(({ result }) => result));
  const late = start('late');
  late.body.end('done');
  assert.equal((await late.result)?.state, 'ready');
});

test('of two bodies for one attachment only the first is accepted', async (t) => {
  const { upload, accepted, files } = await harness(t);
  const bodies = [new PassThrough(), new PassThrough()];
  const results = bodies.map((body) => upload(body));
  await tick();
  for (const body of bodies) body.end('done');
  assert.deepEqual(
    (await Promise.all(results)).map((result) => result?.state),
    ['ready', 'ready']
  );
  assert.equal(accepted(), 1);
  assert.deepEqual(await files(), ['original']);
});

test('a body is cut at its reserved size, not at the largest allowed one', async (t) => {
  const { upload, failed, files } = await harness(t);
  const body = new PassThrough();
  const result = upload(body);
  body.write(Buffer.alloc(101));
  await assert.rejects(result, { code: 'media_size_mismatch', statusCode: 413 });
  assert.deepEqual(failed, ['media_size_mismatch']);
  assert.deepEqual(await files(), []);
});

test('a busy database does not hide why an upload failed', async (t) => {
  const { upload } = await harness(t, {
    lock: () => {
      throw new Error('timeout exceeded when trying to connect');
    }
  });
  const body = new PassThrough();
  const result = upload(body);
  body.write(Buffer.alloc(101));
  await assert.rejects(result, { code: 'media_size_mismatch' });
});
