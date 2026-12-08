import type { MigrationBuilder } from 'node-pg-migrate';

export function up(pgm: MigrationBuilder): void {
  pgm.sql(`
    SET LOCAL lock_timeout='5s';
    ALTER TABLE private_call_owners ADD COLUMN mixed_compatible boolean NOT NULL DEFAULT false;
    CREATE TABLE private_call_media_leases (
      id uuid PRIMARY KEY,
      owner_id uuid NOT NULL REFERENCES private_call_owners(id) ON DELETE CASCADE,
      remote_owner_id uuid NOT NULL REFERENCES private_call_owners(id) ON DELETE CASCADE,
      operation_id uuid NOT NULL,
      sources text[] NOT NULL,
      phase text NOT NULL CHECK(phase IN ('preparing','ready','granting','active','retiring','retired')),
      issued_at timestamptz NOT NULL,
      bootstrap_expires_at timestamptz NOT NULL,
      expires_at timestamptz NOT NULL,
      forwarded_at timestamptz,
      participant_sid text,
      UNIQUE(owner_id,operation_id),
      CHECK(owner_id<>remote_owner_id),
      CHECK(cardinality(sources)<=3 AND sources <@ ARRAY['camera','screen_share','screen_share_audio'] AND
        (NOT ('screen_share_audio'=ANY(sources)) OR 'screen_share'=ANY(sources)))
    );
    CREATE UNIQUE INDEX private_call_media_current ON private_call_media_leases(owner_id) WHERE phase!='retired';
    CREATE INDEX private_call_media_remote ON private_call_media_leases(remote_owner_id) WHERE phase!='retired';
  `);
}

export function down(pgm: MigrationBuilder): void {
  pgm.sql(`
    SET LOCAL lock_timeout='5s';
    DO $$ BEGIN
      IF EXISTS(SELECT 1 FROM private_call_media_leases WHERE phase!='retired') THEN
        RAISE EXCEPTION 'Retire private call media companions before downgrading';
      END IF;
    END $$;
    DROP TABLE private_call_media_leases;
    ALTER TABLE private_call_owners DROP COLUMN mixed_compatible;
  `);
}
