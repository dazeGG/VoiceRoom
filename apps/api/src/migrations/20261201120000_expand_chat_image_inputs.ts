import type { MigrationBuilder } from 'node-pg-migrate';

function replaceChecks(pgm: MigrationBuilder, maxBytes: number, imageMimes: string): void {
  pgm.sql(`
    ALTER TABLE message_attachments
      DROP CONSTRAINT message_attachments_bytes_check,
      ADD CONSTRAINT message_attachments_bytes_check CHECK (
        (original_bytes IS NULL OR original_bytes BETWEEN 1 AND ${maxBytes})
        AND (reserved_bytes IS NULL OR reserved_bytes BETWEEN 1 AND ${maxBytes})
        AND (processed_bytes IS NULL OR processed_bytes > 0)
        AND (preview_bytes IS NULL OR preview_bytes > 0)
      ) NOT VALID,
      DROP CONSTRAINT message_attachments_mime_check,
      ADD CONSTRAINT message_attachments_mime_check CHECK (
        mime_type IS NULL OR mime_type IN (${imageMimes}) OR (
          mime_type = 'text/plain' AND context = 'dm' AND (metadata->>'kind') IS NOT DISTINCT FROM 'diagnostics'
        )
      ) NOT VALID;
    ALTER TABLE message_attachments
      VALIDATE CONSTRAINT message_attachments_bytes_check,
      VALIDATE CONSTRAINT message_attachments_mime_check;
  `);
}

const LEGACY_IMAGE_MIMES = "'image/jpeg', 'image/png', 'image/webp'";

export function up(pgm: MigrationBuilder): void {
  pgm.sql("SET LOCAL lock_timeout = '5s'");
  replaceChecks(pgm, 20 * 1024 * 1024, `${LEGACY_IMAGE_MIMES}, 'image/gif', 'image/avif', 'image/tiff'`);
}

export function down(pgm: MigrationBuilder): void {
  pgm.sql("SET LOCAL lock_timeout = '5s'");
  // Validation aborts the rollback if existing attachments need the expanded
  // limits. Leave those attachments intact so an operator can preserve them.
  replaceChecks(pgm, 10 * 1024 * 1024, LEGACY_IMAGE_MIMES);
}
