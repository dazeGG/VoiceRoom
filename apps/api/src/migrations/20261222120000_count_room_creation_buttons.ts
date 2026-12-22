import type { MigrationBuilder } from 'node-pg-migrate';

export function up(pgm: MigrationBuilder): void {
  pgm.sql(`
    CREATE TABLE IF NOT EXISTS metrics_room_creation_days (
      day date NOT NULL,
      button text NOT NULL,
      creator_kind text NOT NULL CHECK (creator_kind IN ('account', 'guest')),
      room_kind text NOT NULL CHECK (room_kind IN ('permanent', 'temporary')),
      count bigint NOT NULL CHECK (count > 0),
      PRIMARY KEY (day, button, creator_kind, room_kind)
    );
  `);
}

export function down(): void {
  // Keep the permanent counters across an application rollback.
}
