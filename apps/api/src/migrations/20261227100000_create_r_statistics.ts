// Anonymous daily statistics of VoiceRoom R: one report per random id and day,
// with only the date it arrived, and the totals without ids that outlive it.
// A rollback drops both; the previous release reads neither.

import type { MigrationBuilder } from 'node-pg-migrate';

export function up(pgm: MigrationBuilder): void {
  pgm.sql(`
    SET LOCAL lock_timeout='5s';
    CREATE TABLE r_statistics_reports (
      id uuid NOT NULL,
      day date NOT NULL,
      received date NOT NULL,
      report jsonb NOT NULL,
      PRIMARY KEY (id, day)
    );
    CREATE INDEX r_statistics_reports_day_idx ON r_statistics_reports (day);
    CREATE TABLE r_statistics_days (
      day date NOT NULL,
      app text NOT NULL,
      cpu text NOT NULL,
      gpus text[] NOT NULL,
      reports integer NOT NULL CHECK (reports > 0),
      launches bigint NOT NULL,
      unclean_ends bigint NOT NULL,
      freezes bigint NOT NULL,
      encoder_fallbacks bigint NOT NULL,
      voice_reports integer NOT NULL,
      voice_minutes bigint NOT NULL,
      voice_cpu_median real,
      voice_cpu_p95 real,
      voice_memory_mb real,
      stream_reports integer NOT NULL,
      stream_minutes bigint NOT NULL,
      stream_cpu_median real,
      stream_cpu_p95 real,
      stream_memory_mb real,
      PRIMARY KEY (day, app, cpu, gpus)
    );
  `);
}

export function down(pgm: MigrationBuilder): void {
  pgm.sql(`
    SET LOCAL lock_timeout='5s';
    DROP TABLE r_statistics_days;
    DROP TABLE r_statistics_reports;
  `);
}
