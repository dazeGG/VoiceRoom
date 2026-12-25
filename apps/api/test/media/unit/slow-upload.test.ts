// The client sets the pace of an upload body, so receiving it must not hold a database connection.

import assert from 'node:assert/strict';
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
  let row: Attachment = attachment({
    id: ID,
    context: 'dm',
    state: 'pending',
    internalState: 'uploading',
    reservedBytes: 100,
    metadata: { kind: 'file' }
  });
  const { uploadTimeoutMs } = options;
  const service = createMediaService({
    attachmentRepository: fake<AttachmentRepository>({
      // Whoever asks owns the slot: the limits are what is tested.
      findById: async () => row,
      async withAttachmentLock(_id, operation) {
        options.lock?.();
        locks.taken += 1;
        const run = queue.then(() => operation(fakeDb()));
        queue = run.catch(() => {});
        return run;
      },
      async markFileReady(_id, { bytes }) {
        row = attachment({ ...row, state: 'ready', internalState: 'ready', originalBytes: bytes });
        return row;
      },
      async markFailed(_id, code) {
        failed.push(code);
        row = attachment({ ...row, state: 'failed', internalState: 'failed' });
        return row;
      }
    }),
    jobRepository: fake<MediaJobRepository>(),
    pressureService: fake<MediaPressureService>({ assertAcceptingUploads: async () => fake() }),
    quotaService: fake<MediaQuotaService>(),
    storage,
    ...(uploadTimeoutMs !== undefined && { uploadTimeoutMs })
  });
  const upload = (stream: PassThrough, ownerId = 'owner') =>
    service.upload({ id: ID, ownerId, stream, originalName: 'a.bin' });
  const files = () => fs.promises.readdir(path.join(root, ID)).catch(() => []);
  return { upload, locks, failed, files };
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

test('one account receives a limited number of bodies at once', async (t) => {
  const { upload } = await harness(t);
  const bodies = Array.from({ length: 16 }, () => new PassThrough());
  const open = Promise.allSettled(bodies.map((body) => upload(body)));
  await tick();
  await assert.rejects(upload(new PassThrough()), { code: 'upload_rate_limited', statusCode: 429 });
  for (const body of bodies) body.end('done');
  assert.ok((await open).every(({ status }) => status === 'fulfilled'));
  const next = new PassThrough();
  next.end('again');
  assert.equal((await upload(next))?.state, 'ready');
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
