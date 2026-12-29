import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { createAttachmentRepository } from '../../../src/domains/media/attachment.repository.ts';
import { runMigrations } from '../../../src/lib/migrate.ts';
import { kyselyOn } from '../../../src/platform/db/kysely.ts';
import { createTestDatabase } from '../../db-harness.ts';
import { rollBackThrough } from '../../migration-steps.ts';

const skip = !process.env.TEST_DATABASE_URL;
const quiet = { log() {}, info() {}, warn() {}, error() {} };
const MIGRATION = '20261226120000_add_voice_listened_at';

test('voice messages from before the mark count as listened, later ones do not', { skip }, async (t) => {
  const { databaseUrl, pool, cleanup } = await createTestDatabase(t);
  t.after(cleanup);
  const db = kyselyOn(pool);
  await rollBackThrough(databaseUrl, MIGRATION);
  const columns = async () =>
    (
      await pool.query<{ is_nullable: string; column_default: string | null }>(
        `SELECT is_nullable, column_default FROM information_schema.columns
         WHERE table_name = 'message_attachments' AND column_name = 'listened_at'`
      )
    ).rows;
  assert.deepEqual(await columns(), []);

  await db
    .insertInto('users')
    .values([
      { id: 'a', login: 'alice', display_name: 'Alice', password_hash: 'x' },
      { id: 'b', login: 'bob', display_name: 'Bob', password_hash: 'x' }
    ])
    .execute();
  const message = async () => {
    const id = randomUUID();
    await db.insertInto('direct_messages').values({ id, sender_id: 'a', recipient_id: 'b', body: '' }).execute();
    return id;
  };
  const recording = async (messageId: string | null) => {
    const id = randomUUID();
    await db
      .insertInto('message_attachments')
      .values({
        id,
        owner_id: 'a',
        context: 'dm',
        state: 'ready',
        mime_type: 'audio/webm',
        original_bytes: 10,
        original_storage_key: `${id}/original`,
        ready_at: new Date(),
        metadata: JSON.stringify({ kind: 'file', voice: { durationMs: 10, peaks: [1] } }),
        ...(messageId && { direct_message_id: messageId, attachment_order: 0, bound_at: new Date() })
      })
      .execute();
    return id;
  };
  const listened = async (id: string) =>
    (
      await pool.query<{ listened: boolean }>(
        'SELECT listened_at IS NOT NULL AS listened FROM message_attachments WHERE id = $1',
        [id]
      )
    ).rows[0]?.listened;

  const old = await recording(await message());
  const draft = await recording(null);
  await runMigrations({ databaseUrl, logger: quiet });
  assert.deepEqual(await columns(), [{ is_nullable: 'YES', column_default: null }]);
  assert.equal(await listened(old), true);
  assert.equal(await listened(await recording(await message())), false);

  // A recording uploaded before the migration and sent after it is a new message.
  await createAttachmentRepository({ pool }).bindReady({
    ownerId: 'a',
    context: 'dm',
    messageId: await message(),
    attachmentIds: [draft]
  });
  assert.equal(await listened(draft), false);

  await rollBackThrough(databaseUrl, MIGRATION);
  assert.deepEqual(await columns(), []);
  assert.equal((await db.selectFrom('message_attachments').select('id').execute()).length, 3);
  await runMigrations({ databaseUrl, logger: quiet });
  assert.equal(await listened(old), true);
});
