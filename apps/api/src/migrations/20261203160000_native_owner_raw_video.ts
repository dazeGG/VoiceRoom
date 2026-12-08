import type { MigrationBuilder } from 'node-pg-migrate';

export function up(pgm: MigrationBuilder): void {
  pgm.sql(`
    SET LOCAL lock_timeout='5s';
    ALTER TABLE native_voice_owner_transfers ADD COLUMN raw_video_sources text[] NOT NULL DEFAULT '{}'
      CHECK (cardinality(raw_video_sources) <= 1 AND raw_video_sources <@ ARRAY['camera','screen_share']);
  `);
}

export function down(pgm: MigrationBuilder): void {
  pgm.sql(`
    SET LOCAL lock_timeout='5s';
    LOCK TABLE native_voice_owner_transfers IN ACCESS EXCLUSIVE MODE;
    DO $$ BEGIN
      IF EXISTS(SELECT 1 FROM native_voice_owner_transfers WHERE phase!='retired' AND cardinality(raw_video_sources)>0) THEN
        RAISE EXCEPTION 'Retire native video owners before downgrading';
      END IF;
    END $$;
    ALTER TABLE native_voice_owner_transfers DROP COLUMN raw_video_sources;
  `);
}
