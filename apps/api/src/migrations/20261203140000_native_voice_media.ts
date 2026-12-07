import type { MigrationBuilder } from 'node-pg-migrate';

export function up(pgm: MigrationBuilder): void {
  pgm.sql(`
    SET LOCAL lock_timeout='5s';
    CREATE TABLE native_voice_mixed_blocks (
      room_id varchar(48) NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
      media_revision integer NOT NULL,
      PRIMARY KEY(room_id,media_revision)
    );
    -- No pre-migration credential recorded support for secondary identities.
    INSERT INTO native_voice_mixed_blocks SELECT id,media_revision FROM rooms WHERE kind='main';
    CREATE TABLE native_voice_media_leases (
      id uuid PRIMARY KEY, owner_id uuid NOT NULL REFERENCES native_voice_owner_transfers(id),
      operation_id uuid NOT NULL, sources text[] NOT NULL,
      phase text NOT NULL CHECK(phase IN ('preparing','ready','granting','active','retiring','retired')),
      issued_at timestamptz NOT NULL, bootstrap_expires_at timestamptz NOT NULL, expires_at timestamptz NOT NULL,
      forwarded_at timestamptz, participant_sid text, UNIQUE(owner_id,operation_id),
      CHECK (cardinality(sources) BETWEEN 0 AND 3 AND sources <@ ARRAY['camera','screen_share','screen_share_audio'] AND
        (NOT 'screen_share_audio'=ANY(sources) OR 'screen_share'=ANY(sources)))
    );
    CREATE UNIQUE INDEX native_voice_media_live_owner ON native_voice_media_leases(owner_id) WHERE phase!='retired';
    CREATE FUNCTION fence_mixed_voice_grant() RETURNS trigger LANGUAGE plpgsql AS $$
    DECLARE revision integer;
    BEGIN
      IF NEW.metadata @> '{"mixedCompatible":true}' OR
        (position('#' IN NEW.peer_id)>0 AND position('#owner.' IN NEW.peer_id)=0)
        THEN RETURN NEW; END IF;
      SELECT media_revision INTO revision FROM rooms WHERE id=NEW.room_id AND kind='main';
      IF NOT FOUND THEN RETURN NEW; END IF;
      PERFORM pg_advisory_xact_lock(hashtextextended('native-media:' || NEW.room_id,0));
      IF EXISTS(SELECT 1 FROM native_voice_media_leases c JOIN native_voice_owner_transfers o ON o.id=c.owner_id
        WHERE o.room_id=NEW.room_id AND c.phase!='retired') THEN
        RAISE EXCEPTION 'Mixed media cutoff is pending';
      END IF;
      INSERT INTO native_voice_mixed_blocks VALUES(NEW.room_id, revision) ON CONFLICT DO NOTHING;
      RETURN NEW;
    END $$;
    CREATE TRIGGER fence_mixed_voice_grant BEFORE INSERT ON livekit_gate_credentials
      FOR EACH ROW EXECUTE FUNCTION fence_mixed_voice_grant();
    CREATE FUNCTION bump_voice_media_mapping() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF NEW.phase!=OLD.phase AND (NEW.phase='active' OR OLD.phase='active') THEN
        UPDATE native_voice_owner_rooms m SET mapping_revision=nextval('native_voice_owner_revision')
          FROM native_voice_owner_transfers o WHERE o.id=NEW.owner_id AND m.room_id=o.room_id AND m.media_revision=o.media_revision;
      END IF;
      RETURN NEW;
    END $$;
    CREATE TRIGGER bump_voice_media_mapping AFTER UPDATE OF phase ON native_voice_media_leases
      FOR EACH ROW EXECUTE FUNCTION bump_voice_media_mapping();
    CREATE FUNCTION fence_voice_media_parent_retirement() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF NEW.phase='retired' AND OLD.phase!='retired' AND EXISTS (
        SELECT 1 FROM native_voice_media_leases WHERE owner_id=NEW.id AND phase!='retired'
      ) THEN RAISE EXCEPTION 'Voice media child cutoff is pending'; END IF;
      RETURN NEW;
    END $$;
    CREATE TRIGGER fence_voice_media_parent_retirement BEFORE UPDATE OF phase ON native_voice_owner_transfers
      FOR EACH ROW EXECUTE FUNCTION fence_voice_media_parent_retirement();
  `);
}
export function down(pgm: MigrationBuilder): void {
  pgm.sql(`
    DO $$ BEGIN IF EXISTS(SELECT 1 FROM native_voice_media_leases WHERE phase!='retired') THEN
      RAISE EXCEPTION 'Retire managed media companions before reverting the schema'; END IF; END $$;
    DROP TRIGGER fence_voice_media_parent_retirement ON native_voice_owner_transfers;
    DROP FUNCTION fence_voice_media_parent_retirement();
    DROP TRIGGER bump_voice_media_mapping ON native_voice_media_leases;
    DROP FUNCTION bump_voice_media_mapping();
    DROP TABLE native_voice_media_leases;
    DROP TRIGGER fence_mixed_voice_grant ON livekit_gate_credentials;
    DROP FUNCTION fence_mixed_voice_grant();
    DROP TABLE native_voice_mixed_blocks;
  `);
}
