import type pg from 'pg';
import crypto from 'node:crypto';
import sharp from 'sharp';
import { attachmentKind } from '../domains/media/attachment.policy.ts';
import {
  MAX_INPUT_PIXELS,
  MAX_UPLOAD_BYTES,
  detectExactContainer,
  imagePageCount,
  matchesImageContainer,
  openImage
} from '../domains/media/image-input.policy.ts';
import { MediaJobFenceError } from '../domains/media/media-job.repository.ts';
import type { MediaJob, MediaJobRepository } from '../domains/media/media-job.repository.ts';
import type { MediaPressureService } from '../domains/media/media-pressure.service.ts';
import type { AttachmentRepository } from '../domains/media/attachment.repository.ts';
import type { MediaStorage } from '../domains/media/storage.ts';
import { recordMediaOldestPending } from '../lib/metrics.ts';
import { LOG_EVENTS } from '../lib/log-events.ts';
import { createLogger } from '../lib/logger.ts';
import { readWorkerConfig } from '../app/config.ts';
import { codeOf } from '../platform/error-code.ts';

type WorkerLogger = {
  info?(...args: unknown[]): void;
  warn(...args: unknown[]): void;
  error(...args: unknown[]): void;
  fatal?(...args: unknown[]): void;
};

const DEFAULTS = Object.freeze({ batchSize: 10, concurrency: 2, leaseMs: 120_000, maxAttempts: 5, timeoutMs: 30_000 });
const PROCESSED_EDGE = 2048;
const PREVIEW_EDGE = 512;
const RESIZE = { fit: 'inside', withoutEnlargement: true } as const;

function retryDelay(attempts: number): number {
  return Math.min(15 * 60 * 1000, 5_000 * 2 ** Math.max(0, attempts - 1));
}

function timeout<T>(operation: (signal: AbortSignal) => Promise<T>, timeoutMs: number): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    operation(controller.signal),
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        const error = Object.assign(new Error('Media processing timed out'), { code: 'media_processing_timeout' });
        reject(error);
        controller.abort(error);
      }, timeoutMs);
      timer.unref?.();
    })
  ]).finally(() => clearTimeout(timer));
}

function delay(milliseconds: number, signal?: AbortSignal): Promise<void> {
  return new Promise<void>((resolve) => {
    const timer = setTimeout(done, milliseconds);
    function done() {
      clearTimeout(timer);
      signal?.removeEventListener('abort', done);
      resolve();
    }
    signal?.addEventListener('abort', done, { once: true });
  });
}

async function transform(
  stream: AsyncIterable<Buffer | Uint8Array, unknown, unknown>,
  signal: AbortSignal
): Promise<{ preview: Buffer; processed: Buffer }> {
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of stream) {
    signal.throwIfAborted();
    const value = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    bytes += value.length;
    if (bytes > MAX_UPLOAD_BYTES) throw new Error('Media source exceeds the processing limit');
    chunks.push(value);
  }
  const buffer = Buffer.concat(chunks, bytes);
  const container = detectExactContainer(buffer);
  if (!container) throw new Error('Media source is not a supported raster image');
  const firstPage = openImage(buffer, MAX_INPUT_PIXELS);
  const metadata = await firstPage.metadata();
  if (!matchesImageContainer(container, metadata)) throw new Error('Media source does not match its container');
  const pages = imagePageCount(container, metadata);
  const animated = pages > 1;
  const timing = animated ? { delay: metadata.delay, loop: metadata.loop } : {};
  const processedOptions = { quality: 86, effort: 4, ...timing };
  const previewOptions = { quality: 78, effort: 4, ...timing };
  // Sharp stacks frames vertically: the 64 Mi-pixel cap covers all frames
  // together (640 × 480 at 30 fps for 5 seconds uses 46,080,000 pixels).
  const image = animated ? openImage(buffer, MAX_INPUT_PIXELS, { animated: true }) : firstPage;
  if (animated && (metadata.orientation ?? 1) > 1) {
    await image.metadata(); // Check the full stack's pixel budget before opening pages separately.
    // Orient one frame at a time: rotating a stacked image can fail or reverse frame order.
    const processedFrames: Buffer[] = [];
    const previewFrames: Buffer[] = [];
    for (let page = 0; page < pages; page++) {
      signal.throwIfAborted();
      const frame = openImage(buffer, MAX_INPUT_PIXELS, { page });
      const oriented = await frame.rotate().resize(PROCESSED_EDGE, PROCESSED_EDGE, RESIZE).png().toBuffer();
      processedFrames.push(oriented);
      previewFrames.push(await sharp(oriented).resize(PREVIEW_EDGE, PREVIEW_EDGE, RESIZE).png().toBuffer());
    }
    signal.throwIfAborted();
    // Resize each frame before joining so Sharp retains the frame boundaries.
    const [processed, preview] = await Promise.all([
      sharp(processedFrames, { join: { animated: true } })
        .webp(processedOptions)
        .toBuffer(),
      sharp(previewFrames, { join: { animated: true } })
        .webp(previewOptions)
        .toBuffer()
    ]);
    return { preview, processed };
  }
  signal.throwIfAborted();
  const input = image.rotate();
  const processedPromise = input
    .clone()
    .resize(PROCESSED_EDGE, PROCESSED_EDGE, RESIZE)
    .webp(processedOptions)
    .toBuffer();
  const previewPromise = input.clone().resize(PREVIEW_EDGE, PREVIEW_EDGE, RESIZE).webp(previewOptions).toBuffer();
  const [processed, preview] = await Promise.all([processedPromise, previewPromise]);
  return { preview, processed };
}

function createMediaProcessingWorker({
  attachmentRepository,
  jobRepository,
  pressureService,
  storage,
  workerId = `media-${crypto.randomUUID()}`,
  batchSize = DEFAULTS.batchSize,
  concurrency = DEFAULTS.concurrency,
  leaseMs = DEFAULTS.leaseMs,
  maxAttempts = DEFAULTS.maxAttempts,
  timeoutMs = DEFAULTS.timeoutMs,
  observeOldestPending = recordMediaOldestPending,
  logger = createLogger({ name: 'worker.media-processing' })
}: {
  attachmentRepository: AttachmentRepository;
  jobRepository: MediaJobRepository;
  pressureService: Pick<MediaPressureService, 'canClaimWork'>;
  storage: MediaStorage;
  workerId?: string;
  batchSize?: number;
  concurrency?: number;
  leaseMs?: number;
  maxAttempts?: number;
  timeoutMs?: number;
  observeOldestPending?: (ageMs: unknown) => void;
  logger?: WorkerLogger;
}) {
  let stopping = false;

  async function processJob(job: MediaJob): Promise<void> {
    let heartbeat: ReturnType<typeof setInterval> | undefined;
    try {
      heartbeat = setInterval(
        () => {
          void jobRepository.renew(job.id, { workerId, fencingToken: job.fencingToken, leaseMs }).catch(() => {});
        },
        Math.max(1_000, Math.floor(leaseMs / 3))
      );
      heartbeat.unref?.();
      const attachment = await attachmentRepository.findById(job.attachmentId);
      if (!attachment || attachment.internalState !== 'processing' || attachmentKind(attachment) !== 'image') {
        await jobRepository.complete(job.id, { workerId, fencingToken: job.fencingToken });
        return;
      }
      const source = await storage.openRead(job.attachmentId, 'original');
      const output = await timeout((signal) => transform(source.stream, signal), timeoutMs);
      const processed = await storage.save(job.attachmentId, 'processed', output.processed);
      const preview = await storage.save(job.attachmentId, 'preview', output.preview);
      await jobRepository.completeProcessing(job.id, {
        workerId,
        fencingToken: job.fencingToken,
        attachmentRepository,
        attachmentResult: {
          processedStorageKey: processed.key,
          previewStorageKey: preview.key,
          processedBytes: processed.bytes,
          previewBytes: preview.bytes
        }
      });
    } catch (error) {
      if (error instanceof MediaJobFenceError || codeOf(error) === 'MEDIA_JOB_FENCE_LOST') return;
      try {
        const failed = await jobRepository.fail(job.id, {
          workerId,
          fencingToken: job.fencingToken,
          error,
          retryDelayMs: retryDelay(job.attempts),
          maxAttempts
        });
        // A retry is routine; exhausting the attempts means an upload the user
        // is still waiting on will never appear, so the two are separated by
        // level rather than both vanishing into the retry loop.
        const dead = failed.state === 'dead';
        logger[dead ? 'error' : 'warn'](
          {
            evt: LOG_EVENTS.MEDIA_JOB_FAILED,
            jobId: job.id,
            attachmentId: job.attachmentId,
            attempt: job.attempts,
            maxAttempts,
            state: failed.state,
            err: error
          },
          dead ? 'media job exhausted its attempts' : 'media job attempt failed'
        );
        if (dead) {
          const code = codeOf(error);
          await attachmentRepository.markFailed(
            job.attachmentId,
            typeof code === 'string' && code ? code : 'media_processing_failed'
          );
        }
      } catch (failure) {
        if (!(failure instanceof MediaJobFenceError)) throw failure;
      }
    } finally {
      clearInterval(heartbeat);
    }
  }

  async function runOnce(): Promise<number> {
    observeOldestPending(await jobRepository.oldestPendingAgeMs());
    if (stopping || !(await pressureService.canClaimWork())) return 0;
    const jobs = await jobRepository.claimBatch({ workerId, limit: batchSize, leaseMs });
    for (let offset = 0; offset < jobs.length; offset += concurrency) {
      await Promise.all(jobs.slice(offset, offset + concurrency).map(processJob));
      if (stopping) break;
    }
    return jobs.length;
  }

  async function run({ idleMs = 1_000, signal }: { idleMs?: number; signal?: AbortSignal } = {}): Promise<void> {
    while (!stopping && !signal?.aborted) {
      const count = await runOnce();
      if (!count) await delay(idleMs, signal);
    }
  }

  return Object.freeze({
    run,
    runOnce,
    stop: () => {
      stopping = true;
    }
  });
}

async function main(env: NodeJS.ProcessEnv, pool: pg.Pool): Promise<void> {
  const config = readWorkerConfig(env);
  if (!config.MEDIA_PROCESSING_CLAIM_ENABLED) return;
  const { createAttachmentRepository } = await import('../domains/media/attachment.repository.ts');
  const { createMediaJobRepository } = await import('../domains/media/media-job.repository.ts');
  const { createMediaPressureService } = await import('../domains/media/media-pressure.service.ts');
  const { createMediaStorage } = await import('../domains/media/storage.ts');
  const storage = createMediaStorage({ rootDir: config.MEDIA_STORAGE_DIR });
  await storage.freeSpace();
  const worker = createMediaProcessingWorker({
    attachmentRepository: createAttachmentRepository({ pool }),
    jobRepository: createMediaJobRepository({ pool }),
    pressureService: createMediaPressureService({ storagePath: storage.root }),
    storage
  });
  const controller = new AbortController();
  const shutdown = () => {
    worker.stop();
    controller.abort();
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
  await worker.run({ signal: controller.signal });
}

export { DEFAULTS, createMediaProcessingWorker, main, retryDelay, transform };
