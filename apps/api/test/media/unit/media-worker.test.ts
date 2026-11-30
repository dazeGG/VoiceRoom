import assert from 'node:assert/strict';
import sharp from 'sharp';
import test from 'node:test';
import { Readable } from 'node:stream';
import type { AttachmentRepository } from '../../../src/domains/media/attachment.repository.ts';
import { MediaJobFenceError, type MediaJobRepository } from '../../../src/domains/media/media-job.repository.ts';
import type { MediaStorage } from '../../../src/domains/media/storage.ts';
import { DEFAULTS, createMediaProcessingWorker, retryDelay } from '../../../src/workers/media-processing.ts';
import { attachment, fake, mediaJob } from '../../fakes/index.ts';
import { twoPageTiff } from '../image-fixtures.ts';

test('G77-A01 worker defaults, bounded exponential backoff and pressure claim-stop are exact', async () => {
  assert.deepEqual(DEFAULTS, { batchSize: 10, concurrency: 2, leaseMs: 120000, maxAttempts: 5, timeoutMs: 30000 });
  assert.equal(retryDelay(1), 5000);
  assert.equal(retryDelay(20), 15 * 60 * 1000);
  let claims = 0;
  let storageReads = 0;
  const worker = createMediaProcessingWorker({
    attachmentRepository: fake<AttachmentRepository>(),
    storage: fake<MediaStorage>(),
    pressureService: {
      async canClaimWork() {
        return false;
      }
    },
    jobRepository: fake<MediaJobRepository>({
      async oldestPendingAgeMs() {
        storageReads += 1;
        return 42_000;
      },
      async claimBatch() {
        claims += 1;
        return [];
      }
    }),
    observeOldestPending(age) {
      assert.equal(age, 42_000);
    }
  });
  assert.equal(await worker.runOnce(), 0);
  assert.equal(await worker.runOnce(), 0);
  assert.equal(claims, 0);
  assert.equal(storageReads, 2);
});

test('G77-A02 fencing loss cannot publish ready/failed state and processing owns both variants', async () => {
  let failed = 0;
  let observedAge = 0;
  const worker = createMediaProcessingWorker({
    pressureService: {
      async canClaimWork() {
        return true;
      }
    },
    attachmentRepository: fake<AttachmentRepository>({
      async findById() {
        return attachment({ internalState: 'processing' });
      },
      async markFailed() {
        failed += 1;
        return null;
      }
    }),
    storage: fake<MediaStorage>({
      async openRead() {
        throw new MediaJobFenceError();
      }
    }),
    jobRepository: fake<MediaJobRepository>({
      async oldestPendingAgeMs() {
        return 20_000;
      },
      async claimBatch() {
        return [mediaJob({ id: 'j', attachmentId: 'a', createdAt: new Date(Date.now() - 20_000) })];
      },
      async renew() {
        throw new MediaJobFenceError();
      },
      async fail() {
        throw new MediaJobFenceError();
      }
    }),
    observeOldestPending(age) {
      observedAge = Number(age);
    }
  });
  assert.equal(await worker.runOnce(), 1);
  assert.equal(failed, 0);
  assert.ok(observedAge >= 19_000);
});

test('a stale processing job for a chat file is retired without touching its bytes', async () => {
  const completed: string[] = [];
  const job = mediaJob({ id: 'job', attachmentId: 'file' });
  const worker = createMediaProcessingWorker({
    pressureService: { canClaimWork: async () => true },
    attachmentRepository: fake<AttachmentRepository>({
      findById: async () => attachment({ internalState: 'processing', metadata: { kind: 'file' } })
    }),
    storage: fake<MediaStorage>({ openRead: async () => assert.fail('A chat file must not be processed') }),
    jobRepository: fake<MediaJobRepository>({
      oldestPendingAgeMs: async () => 0,
      claimBatch: async () => [job],
      complete: async (id) => {
        completed.push(id);
        return job;
      }
    })
  });
  assert.equal(await worker.runOnce(), 1);
  assert.deepEqual(completed, ['job']);
});

async function processUpload(original: Buffer) {
  const saved: Record<string, Buffer> = {};
  let completed: Record<string, unknown> | null = null;
  const worker = createMediaProcessingWorker({
    pressureService: {
      async canClaimWork() {
        return true;
      }
    },
    attachmentRepository: fake<AttachmentRepository>({
      async findById() {
        return attachment({ internalState: 'processing' });
      }
    }),
    storage: fake<MediaStorage>({
      async openRead() {
        return { key: 'att/original', bytes: original.length, stream: Readable.from([original]) };
      },
      async save(id, variant, bytes) {
        assert.ok(Buffer.isBuffer(bytes), 'the worker saves each variant as one buffer');
        saved[String(variant)] = bytes;
        return { key: `${String(id)}/${String(variant)}`, bytes: bytes.length };
      }
    }),
    jobRepository: fake<MediaJobRepository>({
      async oldestPendingAgeMs() {
        return 0;
      },
      async claimBatch() {
        return [mediaJob({ id: 'job', attachmentId: 'att' })];
      },
      async renew() {
        return mediaJob({ id: 'job', attachmentId: 'att' });
      },
      async completeProcessing(jobId, input) {
        completed = { jobId, ...input.attachmentResult };
        return attachment({ id: 'att' });
      }
    }),
    observeOldestPending() {}
  });
  assert.equal(await worker.runOnce(), 1);
  assert.deepEqual(Object.keys(saved).sort(), ['preview', 'processed']);
  return { saved, completed };
}

test('G77-A03 a claimed upload is turned upright into a WebP image and a preview, then completed', async () => {
  // 40x20 pixels stored sideways: EXIF orientation 6 means "rotate 90° to view".
  const original = await sharp({ create: { width: 40, height: 20, channels: 3, background: '#3366cc' } })
    .jpeg()
    .withMetadata({ orientation: 6 })
    .toBuffer();
  const { saved, completed } = await processUpload(original);
  const processed = await sharp(saved.processed).metadata();
  assert.equal(processed.format, 'webp');
  assert.deepEqual([processed.width, processed.height], [20, 40]);
  assert.equal((await sharp(saved.preview).metadata()).format, 'webp');
  assert.deepEqual(completed, {
    jobId: 'job',
    processedStorageKey: 'att/processed',
    previewStorageKey: 'att/preview',
    processedBytes: saved.processed?.length,
    previewBytes: saved.preview?.length
  });
});

test('a five-second 480p GIF keeps all frames in both WebP variants', async () => {
  const width = 640;
  const pageHeight = 480;
  const pages = 150;
  const raw = { width, height: pageHeight * pages, pageHeight, channels: 3 } as const;
  const frameBytes = width * pageHeight * raw.channels;
  const pixels = Buffer.alloc(frameBytes * pages);
  for (let i = 0; i < pages; i += 1) {
    pixels.fill(i % 2 ? 255 : 0, i * frameBytes, (i + 1) * frameBytes);
  }
  const delay = Array.from({ length: pages }, (_, index) => (index % 3 === 2 ? 40 : 30));
  const source = await sharp(pixels, { raw }).gif({ delay, loop: 3 }).toBuffer();
  const { saved } = await processUpload(source);
  for (const variant of ['processed', 'preview']) {
    const metadata = await sharp(saved[variant]).metadata();
    assert.deepEqual([metadata.format, metadata.pages, metadata.loop], ['webp', pages, 3], variant);
    assert.equal(metadata.width, variant === 'preview' ? 512 : width);
    assert.equal(
      metadata.delay?.reduce((total, delay) => total + delay, 0),
      5000
    );
  }
});

test('an animated WebP stays animated and retains frame timings after EXIF rotation', async () => {
  const original = await sharp(Buffer.from([255, 0, 0, 255, 0, 0, 0, 0, 255, 0, 0, 255]), {
    raw: { width: 2, height: 2, pageHeight: 1, channels: 3 }
  })
    .webp({ delay: [110, 170], loop: 2 })
    .withMetadata({ orientation: 6 })
    .toBuffer();
  const { saved } = await processUpload(original);
  for (const variant of Object.values(saved)) {
    const image = sharp(variant, { animated: true });
    const metadata = await image.metadata();
    assert.deepEqual([metadata.format, metadata.pages, metadata.delay, metadata.loop], ['webp', 2, [110, 170], 2]);
    assert.deepEqual([metadata.width, metadata.pageHeight], [1, 2]);
    const { data, info } = await image.raw().toBuffer({ resolveWithObject: true });
    const nextFrame = 2 * info.channels;
    assert.ok(data.readUInt8(0) > data.readUInt8(2), 'the red frame is first');
    assert.ok(data.readUInt8(nextFrame) < data.readUInt8(nextFrame + 2), 'the blue frame is second');
  }
});

test('a two-page TIFF produces still WebP variants from the first page', async () => {
  const original = await twoPageTiff();
  assert.equal((await sharp(original).metadata()).pages, 2);
  const { saved } = await processUpload(original);
  for (const variant of Object.values(saved)) {
    const image = sharp(variant, { animated: true });
    const { format, pages, width, height } = await image.metadata();
    assert.deepEqual([format, pages ?? 1, width, height], ['webp', 1, 2, 1]);
    const data = await image.raw().toBuffer();
    assert.ok(data.readUInt8(0) > data.readUInt8(2), 'the first page is red');
  }
});
