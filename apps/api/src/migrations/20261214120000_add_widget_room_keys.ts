import type { MigrationBuilder } from 'node-pg-migrate';

export function up(pgm: MigrationBuilder): void {
  pgm.sql(`
    SET LOCAL lock_timeout = '5s';

    ALTER TABLE rooms
      ADD COLUMN widget_key_hash text,
      ADD CONSTRAINT rooms_widget_key_check CHECK (
        widget_key_hash IS NULL OR (kind = 'widget' AND widget_key_hash ~ '^[0-9a-f]{64}$')
      );
    CREATE UNIQUE INDEX rooms_live_widget_key_idx ON rooms (widget_key_hash)
      WHERE widget_key_hash IS NOT NULL AND deleted_at IS NULL;
  `);
}

export function down(pgm: MigrationBuilder): void {
  pgm.sql(`
    SET LOCAL lock_timeout = '5s';

    DROP INDEX rooms_live_widget_key_idx;
    ALTER TABLE rooms DROP CONSTRAINT rooms_widget_key_check, DROP COLUMN widget_key_hash;
  `);
}
