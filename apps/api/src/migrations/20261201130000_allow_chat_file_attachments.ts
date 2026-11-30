import type { MigrationBuilder } from 'node-pg-migrate';

const IMAGE_MIMES = "mime_type IN ('image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/avif', 'image/tiff')";
const FILE = "(metadata->>'kind') IS NOT DISTINCT FROM 'file'";
const DIAGNOSTICS_KIND = "(metadata->>'kind') IS NOT DISTINCT FROM 'diagnostics'";
const DIAGNOSTICS = `mime_type = 'text/plain' AND context = 'dm' AND (${DIAGNOSTICS_KIND})`;
const MIME_BEFORE = `mime_type IS NULL OR ${IMAGE_MIMES} OR (${DIAGNOSTICS})`;
const MIME_AFTER = `mime_type IS NULL OR CASE
  WHEN ${FILE} THEN btrim(mime_type) <> ''
  WHEN ${DIAGNOSTICS_KIND} THEN ${DIAGNOSTICS}
  ELSE ${IMAGE_MIMES}
END`;

const READY_COMMON =
  'mime_type IS NOT NULL AND original_bytes IS NOT NULL AND original_storage_key IS NOT NULL AND ' +
  'ready_at IS NOT NULL AND failure_code IS NULL';
const READY_IMAGE =
  'width IS NOT NULL AND height IS NOT NULL AND processed_storage_key IS NOT NULL AND ' +
  'preview_storage_key IS NOT NULL AND processed_bytes IS NOT NULL AND preview_bytes IS NOT NULL';
const READY_FILE =
  'width IS NULL AND height IS NULL AND processed_storage_key IS NULL AND preview_storage_key IS NULL AND ' +
  'processed_bytes IS NULL AND preview_bytes IS NULL';
const READY_BEFORE = `state <> 'ready' OR (${READY_COMMON} AND (
  (mime_type <> 'text/plain' AND ${READY_IMAGE}) OR (mime_type = 'text/plain' AND ${READY_FILE})
))`;
const READY_AFTER = `state <> 'ready' OR (${READY_COMMON} AND CASE
  WHEN (${FILE}) OR (${DIAGNOSTICS_KIND}) THEN ${READY_FILE}
  ELSE ${READY_IMAGE}
END)`;

const IMAGE_MAX = 20 * 1024 * 1024;
const MAX_BY_KIND = `CASE WHEN ${FILE} THEN ${25 * 1024 * 1024}
  WHEN ${DIAGNOSTICS_KIND} THEN ${512 * 1024} ELSE ${IMAGE_MAX} END`;

function replaceChecks(pgm: MigrationBuilder, maxBytes: number | string, mime: string, ready: string): void {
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
      ADD CONSTRAINT message_attachments_mime_check CHECK (${mime}) NOT VALID,
      DROP CONSTRAINT message_attachments_ready_check,
      ADD CONSTRAINT message_attachments_ready_check CHECK (${ready}) NOT VALID;
    ALTER TABLE message_attachments
      VALIDATE CONSTRAINT message_attachments_bytes_check,
      VALIDATE CONSTRAINT message_attachments_mime_check,
      VALIDATE CONSTRAINT message_attachments_ready_check;
  `);
}

export function up(pgm: MigrationBuilder): void {
  pgm.sql("SET LOCAL lock_timeout = '5s'");
  replaceChecks(pgm, MAX_BY_KIND, MIME_AFTER, READY_AFTER);
}

// Dev and test only. Removing the rows cascades to their jobs. The files on
// disk remain until storage reconciliation removes the orphaned originals.
export function down(pgm: MigrationBuilder): void {
  pgm.sql("SET LOCAL lock_timeout = '5s'");
  pgm.sql(`DELETE FROM message_attachments WHERE ${FILE}`);
  replaceChecks(pgm, IMAGE_MAX, MIME_BEFORE, READY_BEFORE);
}
