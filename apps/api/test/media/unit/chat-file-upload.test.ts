import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import test from 'node:test';
import { CHAT_FILE_MAX_BYTES } from '@voiceroom/shared/contracts/media';
import type { AttachmentRepository } from '../../../src/domains/media/attachment.repository.ts';
import type { MediaQuotaService } from '../../../src/domains/media/media-quota.service.ts';
import { createMediaService } from '../../../src/domains/media/media.service.ts';
import type { MediaStorage } from '../../../src/domains/media/storage.ts';
import { attachment, fake, fakeDb } from '../../fakes/index.ts';

const ID = '123e4567-e89b-42d3-a456-426614174000';
const input = { ownerId: 'owner', context: 'dm', clientRequestId: 'r', kind: 'file', bytes: 6 };

function harness(savedBytes = input.bytes) {
  const draft = attachment({
    id: ID,
    state: 'pending',
    internalState: 'uploading',
    metadata: { kind: 'file' },
    reservedBytes: input.bytes
  });
  const removed: string[] = [];
  const failed: unknown[] = [];
  const service = createMediaService({
    attachmentRepository: fake<AttachmentRepository>({
      findById: async () => draft,
      withAttachmentLock: async (_id, operation) => operation(fakeDb()),
      markFileReady: async (_id, { originalName, bytes, mimeType }) =>
        attachment({
          ...draft,
          state: 'ready',
          internalState: 'ready',
          width: null,
          height: null,
          originalBytes: bytes,
          mimeType,
          metadata: { kind: 'file', originalName }
        }),
      async markFailed(_id, code) {
        failed.push(code);
        return null;
      }
    }),
    jobRepository: { enqueue: async () => assert.fail('A chat file must not enqueue processing') },
    pressureService: { assertAcceptingUploads: async () => fake() },
    quotaService: fake<MediaQuotaService>({ reserve: async () => draft }),
    storage: fake<MediaStorage>({
      async receive(id, variant, _source, options) {
        assert.deepEqual([id, variant, options?.maxBytes], [ID, 'original', input.bytes]);
        return { key: `${ID}/original`, bytes: savedBytes, commit: async () => {}, discard: async () => {} };
      },
      openRead: async () => assert.fail('A chat file must not be inspected'),
      async removeAttachment(id) {
        removed.push(String(id));
        return true;
      }
    })
  });
  const upload = (originalName?: string, mimeType?: string) =>
    service.upload({
      id: ID,
      ownerId: input.ownerId,
      stream: Readable.from([Buffer.from('opaque')]),
      originalName,
      ...(mimeType === undefined ? {} : { mimeType })
    });
  return { service, upload, failed, removed };
}

test('file slots have a 25 MiB limit', async () => {
  const { service } = harness();
  assert.equal((await service.createSlot({ ...input, bytes: CHAT_FILE_MAX_BYTES }))?.kind, 'file');
  await assert.rejects(service.createSlot({ ...input, bytes: CHAT_FILE_MAX_BYTES + 1 }), {
    code: 'media_too_large',
    statusCode: 413,
    message: 'Chat file exceeds 25 MiB'
  });
});

test('files keep a safe basename and a validated display MIME type', async () => {
  const { upload } = harness();
  const sanitized = await upload(`C:\\users\\me\\ \0${'x'.repeat(300)}\u202e\u2066.pdf `, ' Application/PDF ');
  assert.deepEqual(
    [sanitized?.name, sanitized?.mimeType, sanitized?.state],
    [`${'x'.repeat(251)}.pdf`, 'application/pdf', 'ready']
  );
  const fallback = await upload('../\0\u202e', 'text/html; charset=utf-8');
  assert.deepEqual([fallback?.name, fallback?.mimeType], ['file', 'application/octet-stream']);
  const longest = `application/${'x'.repeat(127)}`;
  assert.equal((await upload('a.bin', longest))?.mimeType, longest);
  const tooLong = await upload('a.bin', `application/${'x'.repeat(128)}`);
  assert.equal(tooLong?.mimeType, 'application/octet-stream');
  const unicode = await upload(`${'x'.repeat(250)}😀.pdf`);
  assert.equal(unicode?.name, `${'x'.repeat(250)}.pdf`);
});

test('empty or larger than reserved chat files fail and their stored bytes are removed', async () => {
  for (const [bytes, code] of [
    [0, 'media_size_invalid'],
    [input.bytes + 1, 'media_size_mismatch']
  ] as const) {
    const { upload, failed, removed } = harness(bytes);
    await assert.rejects(upload('archive.zip'), { code, statusCode: 413 });
    assert.deepEqual(failed, [code]);
    assert.deepEqual(removed, [ID]);
  }
});
