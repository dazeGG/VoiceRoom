import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import sharp from 'sharp';
import test from 'node:test';
import { createMediaService } from '../../../src/domains/media/media.service.ts';
import {
  detectExactContainer,
  MAX_INPUT_PIXELS,
  MAX_UPLOAD_BYTES
} from '../../../src/domains/media/image-input.policy.ts';
import { createMediaStorage } from '../../../src/domains/media/storage.ts';
import type { Attachment, AttachmentRepository } from '../../../src/domains/media/attachment.repository.ts';
import type { MediaJobRepository } from '../../../src/domains/media/media-job.repository.ts';
import type { MediaPressureService } from '../../../src/domains/media/media-pressure.service.ts';
import type { MediaQuotaService } from '../../../src/domains/media/media-quota.service.ts';
import { attachment, fake, fakeDb } from '../../fakes/index.ts';
import { twoPageTiff } from '../image-fixtures.ts';
const ID = '123e4567-e89b-42d3-a456-426614174000';

test('G75-A01 upload status survives service restart without owner leakage', async (t) => {
  const root = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'voice-room-upload-'));
  t.after(() => fs.promises.rm(root, { recursive: true, force: true }));
  const storage = createMediaStorage({ rootDir: root });
  const rows = new Map<string, Attachment>([
    [ID, attachment({ id: ID, context: 'dm', state: 'pending', internalState: 'uploading', reservedBytes: 10000 })]
  ]);
  const repository = fake<AttachmentRepository>({
    async findById(id) {
      return rows.get(id) || null;
    },
    async withAttachmentLock(_id, operation) {
      return operation(fakeDb());
    },
    async markUploaded(id, data) {
      assert.equal(data.originalName, 'report.jpg');
      const row = attachment({
        ...rows.get(id),
        mimeType: data.mimeType,
        width: data.width,
        height: data.height,
        originalBytes: data.bytes,
        state: 'processing',
        internalState: 'processing'
      });
      rows.set(id, row);
      return row;
    },
    async markFailed() {
      return null;
    }
  });
  const service = createMediaService({
    attachmentRepository: repository,
    jobRepository: fake<MediaJobRepository>({ enqueue: async () => fake() }),
    pressureService: fake<MediaPressureService>({ assertAcceptingUploads: async () => fake() }),
    quotaService: fake<MediaQuotaService>(),
    storage
  });
  const jpeg = await sharp({ create: { width: 20, height: 10, channels: 3, background: 'red' } })
    .jpeg()
    .withMetadata({ orientation: 6 })
    .toBuffer();
  const uploaded = await service.upload({
    id: ID,
    ownerId: 'owner',
    stream: Readable.from(jpeg),
    mimeType: 'image/jpeg',
    originalName: 'folder/report.jpg'
  });
  assert.equal(uploaded?.state, 'processing');
  assert.equal(uploaded && 'ownerId' in uploaded, false);
  assert.equal((await service.status({ id: ID, ownerId: 'owner' }))?.id, ID);
  await assert.rejects(service.status({ id: ID, ownerId: 'other' }), { statusCode: 404 });
});

test('G75-A02 unknown, corrupt, mismatched and oversized uploads leave no original', async (t) => {
  const root = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'voice-room-upload-'));
  t.after(() => fs.promises.rm(root, { recursive: true, force: true }));
  const storage = createMediaStorage({ rootDir: root });
  const failed: unknown[] = [];
  const repository = fake<AttachmentRepository>({
    async findById(id) {
      return attachment({ id, state: 'pending', internalState: 'uploading', reservedBytes: MAX_UPLOAD_BYTES });
    },
    async withAttachmentLock(_id, operation) {
      return operation(fakeDb());
    },
    async markFailed(_id, code) {
      failed.push(code);
      return null;
    }
  });
  const service = createMediaService({
    attachmentRepository: repository,
    jobRepository: fake<MediaJobRepository>(),
    pressureService: fake<MediaPressureService>({ assertAcceptingUploads: async () => fake() }),
    quotaService: fake<MediaQuotaService>(),
    storage
  });
  const jpeg = await sharp({ create: { width: 2, height: 2, channels: 3, background: 'red' } })
    .jpeg()
    .toBuffer();
  const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="2" height="2"/>');
  const html = Buffer.from('<!DOCTYPE html><p>Example</p>');
  const bmp = Buffer.from(
    'Qk1WAAAAAAAAADYAAAAoAAAAAgAAAAQAAAABABgAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA/wAA/wAAAAD/AAD/AAAAAAAA/wAA/wAAAAD/AAD/AAA=',
    'base64'
  );
  assert.equal(detectExactContainer(svg), '');
  assert.equal(detectExactContainer(html), '');
  const bodies: Array<[Buffer, string, string]> = [
    [svg, 'image/svg+xml', 'media_invalid_image'],
    [bmp, 'image/bmp', 'media_invalid_image'],
    [html, 'text/html', 'media_invalid_image'],
    [Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), jpeg]), 'image/png', 'media_invalid_image'],
    [jpeg, 'image/png', 'media_type_mismatch'],
    [
      Buffer.concat([
        Buffer.from([0xff, 0xd8, 0xff]),
        Buffer.from('payload'),
        Buffer.from([0xff, 0xd9]),
        Buffer.from('polyglot')
      ]),
      'image/jpeg',
      'media_invalid_image'
    ]
  ];
  for (const [body, mime, code] of bodies) {
    await assert.rejects(service.upload({ id: ID, ownerId: 'owner', stream: Readable.from(body), mimeType: mime }), {
      code
    });
  }
  await assert.rejects(
    service.upload({
      id: ID,
      ownerId: 'owner',
      stream: Readable.from(Buffer.alloc(MAX_UPLOAD_BYTES + 1)),
      mimeType: 'image/png'
    }),
    { statusCode: 413 }
  );
  assert.deepEqual(failed, [...bodies.map(([, , code]) => code), 'media_too_large']);
  await assert.rejects(storage.openRead(ID, 'original'), { code: 'ENOENT' });
});

test('chat uploads accept all supported raster headers and phone photos at the new limits', async (t) => {
  const root = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'voice-room-upload-'));
  t.after(() => fs.promises.rm(root, { recursive: true, force: true }));
  const storage = createMediaStorage({ rootDir: root });
  const options = {
    attachmentRepository: fake<AttachmentRepository>({
      async findById(id) {
        return attachment({ id, state: 'pending', internalState: 'uploading', reservedBytes: MAX_UPLOAD_BYTES });
      },
      async withAttachmentLock(_id, operation) {
        return operation(fakeDb());
      },
      async markUploaded(id, { mimeType, bytes, width, height }) {
        return attachment({ id, state: 'processing', mimeType, originalBytes: bytes, width, height });
      },
      async markFailed() {
        return null;
      }
    }),
    jobRepository: fake<MediaJobRepository>({ enqueue: async () => fake() }),
    pressureService: fake<MediaPressureService>({ assertAcceptingUploads: async () => fake() }),
    quotaService: fake<MediaQuotaService>(),
    storage
  };
  const service = createMediaService(options);
  const still = sharp({ create: { width: 2, height: 2, channels: 3, background: 'blue' } });
  const tail = Buffer.from('trailing data');
  const phonePhoto = await sharp({ create: { width: 8000, height: 6000, channels: 3, background: 'red' } })
    .jpeg()
    .toBuffer();
  assert.equal(MAX_INPUT_PIXELS, 64 * 1024 * 1024);
  assert.equal(MAX_UPLOAD_BYTES, 20 * 1024 * 1024);
  const cases = [
    ['jpeg', Buffer.concat([phonePhoto, Buffer.alloc(MAX_UPLOAD_BYTES - phonePhoto.length)]), 8000, 6000],
    ['png', Buffer.concat([await still.clone().png().toBuffer(), tail]), 2, 2],
    ['webp', Buffer.concat([await still.clone().webp().toBuffer(), tail]), 2, 2],
    ['gif', await still.clone().gif().toBuffer(), 2, 2],
    ['avif', await still.clone().avif().toBuffer(), 2, 2],
    ['tiff', await still.clone().tiff().toBuffer(), 2, 2]
  ] as const;
  for (const [format, body, width, height] of cases) {
    assert.equal(detectExactContainer(body), format);
    const claimed = format === 'avif' ? 'application/octet-stream' : `image/${format}`;
    const uploaded = await service.upload({ id: ID, ownerId: 'owner', stream: Readable.from(body), mimeType: claimed });
    assert.deepEqual([uploaded?.mimeType, uploaded?.width, uploaded?.height], [`image/${format}`, width, height]);
  }

  await t.test('the upload pixel limit counts GIF frames and only the first TIFF page', async () => {
    const limited = createMediaService({ ...options, maxInputPixels: 3 });
    const tiff = await twoPageTiff();
    const gif = await sharp(tiff, { animated: true }).gif().toBuffer();
    const upload = (body: Buffer, mimeType: string) =>
      limited.upload({ id: ID, ownerId: 'owner', stream: Readable.from(body), mimeType });
    const uploaded = await upload(tiff, 'image/tiff');
    assert.deepEqual([uploaded?.width, uploaded?.height], [2, 1]);
    await assert.rejects(upload(gif, 'image/gif'), { code: 'media_pixel_limit' });
  });
});
