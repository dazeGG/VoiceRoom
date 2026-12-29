// When the person a voice message was sent to started playing it; NULL until
// then. Voice messages that already exist count as listened, so nobody gets
// marks on old ones. The column is added with a stable default, which
// PostgreSQL stores once in the catalog instead of rewriting or updating rows,
// and the default is dropped at once, so the exclusive lock stays short on a
// big table and later rows start at NULL. Old rows that are not voice messages
// get the value too; only voice messages ever read it.

import type { MigrationBuilder } from 'node-pg-migrate';

export async function up(pgm: MigrationBuilder): Promise<void> {
  pgm.sql("SET LOCAL lock_timeout = '5s'");
  pgm.addColumns('message_attachments', { listened_at: { type: 'timestamptz', default: pgm.func('now()') } });
  pgm.alterColumn('message_attachments', 'listened_at', { default: null });
}

export async function down(pgm: MigrationBuilder): Promise<void> {
  pgm.sql("SET LOCAL lock_timeout = '5s'");
  pgm.dropColumns('message_attachments', ['listened_at']);
}
