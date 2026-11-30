import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { CHAT_FILE_MAX_BYTES, DIAGNOSTICS_MAX_BYTES } from '@voiceroom/shared/contracts/media';
import { runMigrations } from '../../../src/lib/migrate.ts';
import { kyselyOn } from '../../../src/platform/db/kysely.ts';
import { createTestDatabase } from '../../db-harness.ts';
import { rollBackThrough } from '../../migration-steps.ts';

const skip = !process.env.TEST_DATABASE_URL;
const quiet = { log() {}, info() {}, warn() {}, error() {} };
const MIGRATION = '20261201130000_allow_chat_file_attachments';
const IMAGE_MAX = 20 * 1024 * 1024;

test('chat file constraints apply by kind and rollback removes only chat files', { skip }, async (t) => {
  const { databaseUrl, pool, cleanup } = await createTestDatabase(t);
  t.after(cleanup);
  const db = kyselyOn(pool);
  await db.insertInto('users').values({ id: 'a', login: 'alice', display_name: 'Alice', password_hash: 'x' }).execute();

  const ready = ({
    context = 'dm',
    kind = 'file',
    mime = 'application/zip',
    bytes = CHAT_FILE_MAX_BYTES,
    withVariants = false
  } = {}) => {
    const id = randomUUID();
    return db
      .insertInto('message_attachments')
      .values({
        id,
        owner_id: 'a',
        context,
        state: 'ready',
        mime_type: mime,
        original_bytes: bytes,
        original_storage_key: `${id}/original`,
        ready_at: new Date(),
        metadata: JSON.stringify({ kind }),
        ...(withVariants && {
          width: 2,
          height: 2,
          processed_storage_key: `${id}/processed`,
          preview_storage_key: `${id}/preview`,
          processed_bytes: 10,
          preview_bytes: 10
        })
      })
      .returning('id')
      .executeTakeFirstOrThrow();
  };
  const reserve = (kind: string, bytes: number) =>
    db
      .insertInto('message_attachments')
      .values({
        id: randomUUID(),
        owner_id: 'a',
        context: 'dm',
        state: 'uploading',
        reserved_bytes: bytes,
        reservation_expires_at: new Date(Date.now() + 60_000),
        metadata: JSON.stringify({ kind })
      })
      .executeTakeFirstOrThrow();
  const bytesCheck = { code: '23514', constraint: 'message_attachments_bytes_check' };
  const mimeCheck = { code: '23514', constraint: 'message_attachments_mime_check' };
  const readyCheck = { code: '23514', constraint: 'message_attachments_ready_check' };

  await reserve('file', CHAT_FILE_MAX_BYTES);
  await assert.rejects(reserve('file', CHAT_FILE_MAX_BYTES + 1), bytesCheck);
  await assert.rejects(reserve('image', IMAGE_MAX + 1), bytesCheck);
  await assert.rejects(reserve('diagnostics', DIAGNOSTICS_MAX_BYTES + 1), bytesCheck);
  await ready();
  await ready({ context: 'room', mime: 'text/plain' });
  await ready({ mime: 'image/png' });
  await assert.rejects(ready({ bytes: CHAT_FILE_MAX_BYTES + 1 }), bytesCheck);
  await assert.rejects(ready({ mime: '' }), mimeCheck);
  await assert.rejects(ready({ withVariants: true }), readyCheck);
  await assert.rejects(ready({ kind: 'image', mime: 'image/gif', bytes: IMAGE_MAX }), readyCheck);
  await assert.rejects(
    ready({ kind: 'image', mime: 'image/gif', bytes: IMAGE_MAX + 1, withVariants: true }),
    bytesCheck
  );
  await assert.rejects(
    ready({ kind: 'diagnostics', mime: 'text/plain', bytes: DIAGNOSTICS_MAX_BYTES + 1 }),
    bytesCheck
  );
  await assert.rejects(ready({ kind: 'diagnostics', context: 'room', mime: 'text/plain', bytes: 1 }), mimeCheck);
  const image = await ready({ kind: 'image', mime: 'image/gif', bytes: IMAGE_MAX, withVariants: true });
  const diagnostics = await ready({ kind: 'diagnostics', mime: 'text/plain', bytes: DIAGNOSTICS_MAX_BYTES });

  await rollBackThrough(databaseUrl, MIGRATION);
  const preserved = await db.selectFrom('message_attachments').select('id').execute();
  assert.deepEqual(new Set(preserved.map(({ id }) => id)), new Set([image.id, diagnostics.id]));
  await assert.rejects(ready({ bytes: 10 }), mimeCheck);
  await assert.rejects(ready({ mime: 'image/gif', bytes: 10 }), readyCheck);
  await assert.rejects(reserve('file', CHAT_FILE_MAX_BYTES), bytesCheck);

  await runMigrations({ databaseUrl, logger: quiet });
  await ready({ context: 'room' });
});
