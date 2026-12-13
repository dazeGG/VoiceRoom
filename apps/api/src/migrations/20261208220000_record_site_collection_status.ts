import type { MigrationBuilder } from 'node-pg-migrate';

export function up(pgm: MigrationBuilder): void {
  pgm.sql(`
    CREATE TABLE IF NOT EXISTS metrics_site_collection_transitions (
      at timestamptz NOT NULL DEFAULT clock_timestamp() PRIMARY KEY,
      enabled boolean NOT NULL
    );
  `);
}

export function down(): void {
  // Keep the configuration history used by site acquisition reports.
}
