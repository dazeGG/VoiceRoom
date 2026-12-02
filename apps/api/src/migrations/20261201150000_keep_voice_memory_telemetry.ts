import type { MigrationBuilder } from 'node-pg-migrate';

const COLUMNS = {
  memory_total_mb_sum: { type: 'double precision' },
  memory_total_mb_max: { type: 'double precision' },
  memory_polls: { type: 'integer' },
  memory_by_type: { type: 'jsonb' }
} as const;

export async function up(pgm: MigrationBuilder): Promise<void> {
  pgm.sql("SET LOCAL lock_timeout = '5s'");
  pgm.addColumns('voice_session_samples', COLUMNS);
}

export async function down(pgm: MigrationBuilder): Promise<void> {
  pgm.sql("SET LOCAL lock_timeout = '5s'");
  pgm.dropColumns('voice_session_samples', Object.keys(COLUMNS));
}
