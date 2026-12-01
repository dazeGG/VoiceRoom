import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { runMigrations } from '../../../src/lib/migrate.ts';
import { kyselyOn } from '../../../src/platform/db/kysely.ts';
import { createTestDatabase } from '../../db-harness.ts';
import { rollBackThrough } from '../../migration-steps.ts';

const skip = !process.env.TEST_DATABASE_URL;
const quiet = { log() {}, info() {}, warn() {}, error() {} };
const MIGRATION = '20261201140000_widen_attachment_mime_type';
const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

test('attachments keep long MIME types and rollback falls back to the download type', { skip }, async (t) => {
  const { databaseUrl, pool, cleanup } = await createTestDatabase(t);
  t.after(cleanup);
  const db = kyselyOn(pool);
  await db.insertInto('users').values({ id: 'a', login: 'alice', display_name: 'Alice', password_hash: 'x' }).execute();

  const file = (mime: string) => {
    const id = randomUUID();
    return db
      .insertInto('message_attachments')
      .values({
        id,
        owner_id: 'a',
        context: 'dm',
        state: 'ready',
        mime_type: mime,
        original_bytes: 4,
        original_storage_key: `${id}/original`,
        ready_at: new Date(),
        metadata: JSON.stringify({ kind: 'file' })
      })
      .returning('id')
      .executeTakeFirstOrThrow();
  };
  const mimeOf = async (id: string) =>
    (await db.selectFrom('message_attachments').select('mime_type').where('id', '=', id).executeTakeFirstOrThrow())
      .mime_type;

  const sheet = await file(XLSX);
  const pdf = await file('application/pdf');
  const longest = `application/${'x'.repeat(127)}`;
  assert.equal(await mimeOf((await file(longest)).id), longest);
  await assert.rejects(file(`${longest}x`.padEnd(256, 'x')), { code: '22001' });

  await rollBackThrough(databaseUrl, MIGRATION);
  assert.deepEqual([await mimeOf(sheet.id), await mimeOf(pdf.id)], ['application/octet-stream', 'application/pdf']);
  await assert.rejects(file(XLSX), { code: '22001' });

  await runMigrations({ databaseUrl, logger: quiet });
  assert.equal(await mimeOf((await file(XLSX)).id), XLSX);
});
