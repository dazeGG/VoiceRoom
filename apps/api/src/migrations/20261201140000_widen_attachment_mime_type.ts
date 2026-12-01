import type { MigrationBuilder } from 'node-pg-migrate';

// Chat files keep the client's MIME type, and Office types run past 64
// characters. RFC 6838 caps the type and the subtype at 127 characters each,
// so 255 holds any valid one. Widening a varchar does not rewrite the table.
export function up(pgm: MigrationBuilder): void {
  pgm.sql("SET LOCAL lock_timeout = '5s'");
  pgm.sql('ALTER TABLE message_attachments ALTER COLUMN mime_type TYPE varchar(255)');
}

// Dev and test only. A longer type becomes the generic download type, which
// is what the API serves chat files as anyway.
export function down(pgm: MigrationBuilder): void {
  pgm.sql("SET LOCAL lock_timeout = '5s'");
  pgm.sql(
    "UPDATE message_attachments SET mime_type = 'application/octet-stream' WHERE char_length(mime_type) > 32"
  );
  pgm.sql('ALTER TABLE message_attachments ALTER COLUMN mime_type TYPE varchar(32)');
}
