import type { MigrationBuilder } from 'node-pg-migrate';

export function up(pgm: MigrationBuilder): void {
  pgm.sql("SET LOCAL lock_timeout = '5s'");
  pgm.addColumns('rooms', {
    media_region: { type: 'text', notNull: true, default: 'spb' },
    media_revision: { type: 'integer', notNull: true, default: 0 }
  });
  pgm.addConstraint('rooms', 'rooms_media_assignment_check', {
    check: "media_region IN ('spb', 'moscow') AND media_revision >= 0 AND (kind = 'main' OR (media_region = 'spb' AND media_revision = 0))"
  });
}

export function down(pgm: MigrationBuilder): void {
  pgm.sql("SET LOCAL lock_timeout = '5s'");
  pgm.dropConstraint('rooms', 'rooms_media_assignment_check');
  pgm.dropColumns('rooms', ['media_region', 'media_revision']);
}
