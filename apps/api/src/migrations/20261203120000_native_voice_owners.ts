import type { MigrationBuilder } from 'node-pg-migrate';

export function up(pgm: MigrationBuilder): void {
  pgm.sql(`
    SET LOCAL lock_timeout = '5s';
    ALTER TABLE native_voice_leases ADD COLUMN is_owner boolean NOT NULL DEFAULT false;
    CREATE SEQUENCE native_voice_owner_revision;
    CREATE TABLE native_voice_owner_rooms (
      room_id varchar(48) NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
      media_revision integer NOT NULL,
      mode text NOT NULL CHECK (mode IN ('managed','draining','legacy')),
      mapping_revision bigint NOT NULL DEFAULT 0,
      PRIMARY KEY (room_id, media_revision)
    );
    -- No record of every signaling upgrade exists for rooms already in service.
    INSERT INTO native_voice_owner_rooms (room_id,media_revision,mode) SELECT id, media_revision, 'legacy' FROM rooms WHERE kind = 'main';
    CREATE TABLE native_voice_canonical_seats (
      room_id varchar(48) NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
      media_revision integer NOT NULL,
      peer_id text NOT NULL,
      PRIMARY KEY(room_id,media_revision,peer_id)
    );
    CREATE TABLE native_voice_owner_transfers (
      id uuid PRIMARY KEY,
      room_id varchar(48) NOT NULL,
      media_revision integer NOT NULL,
      media_region text NOT NULL CHECK (media_region IN ('spb','moscow')),
      peer_id varchar(80) NOT NULL,
      account_id text NOT NULL,
      generation varchar(32) NOT NULL,
      operation_id uuid NOT NULL,
      previous_id uuid,
      target text NOT NULL CHECK (target IN ('browser','native')),
      phase text NOT NULL CHECK (phase IN ('preparing','ready','granting','active','retiring','retired')),
      issued_at timestamptz NOT NULL,
      bootstrap_expires_at timestamptz NOT NULL,
      principal_epoch integer NOT NULL,
      forwarded_at timestamptz,
      participant_sid text,
      UNIQUE (room_id, peer_id, operation_id),
      UNIQUE NULLS NOT DISTINCT (room_id, media_revision, peer_id, previous_id)
    );
    CREATE INDEX native_voice_owner_live_room ON native_voice_owner_transfers (room_id, media_revision)
      WHERE phase != 'retired';
    CREATE INDEX native_voice_owner_live_account ON native_voice_owner_transfers (account_id,room_id,peer_id)
      WHERE phase != 'retired';
    CREATE UNIQUE INDEX native_voice_owner_issued_seat ON native_voice_owner_transfers(room_id,media_revision,peer_id)
      WHERE phase IN ('ready','granting','active');
    -- The latch also protects a rolling update with an older credential issuer.
    CREATE FUNCTION fence_legacy_voice_grant() RETURNS trigger LANGUAGE plpgsql AS $$
    DECLARE revision integer;
    DECLARE current_mode text;
    BEGIN
      IF position('#' IN NEW.peer_id) > 0 THEN RETURN NEW; END IF;
      SELECT media_revision INTO revision FROM rooms WHERE id = NEW.room_id AND kind='main' FOR SHARE;
      IF NOT FOUND THEN RETURN NEW; END IF;
      INSERT INTO native_voice_owner_rooms (room_id,media_revision,mode)
        VALUES (NEW.room_id, revision, CASE WHEN NEW.metadata @> '{"ownerCompatible":true}' THEN 'managed' ELSE 'legacy' END)
        ON CONFLICT DO NOTHING;
      SELECT mode INTO STRICT current_mode FROM native_voice_owner_rooms
        WHERE room_id=NEW.room_id AND media_revision=revision FOR SHARE;
      IF EXISTS (SELECT 1 FROM native_voice_owner_transfers WHERE room_id=NEW.room_id AND peer_id=NEW.peer_id
        AND media_revision!=revision AND phase!='retired')
      THEN RAISE EXCEPTION 'Prior SFU owner retirement is pending'; END IF;
      IF current_mode != 'legacy' AND (current_mode='draining' OR NOT NEW.metadata @> '{"ownerCompatible":true}' OR
        EXISTS(SELECT 1 FROM native_voice_owner_transfers WHERE room_id=NEW.room_id AND media_revision=revision AND peer_id=NEW.peer_id
          AND (phase!='retired' OR NOT EXISTS (SELECT 1 FROM native_voice_canonical_seats s
            WHERE s.room_id=NEW.room_id AND s.media_revision=revision AND s.peer_id=NEW.peer_id))))
      THEN RAISE EXCEPTION 'Canonical voice admission requires confirmed room downgrade'; END IF;
      IF current_mode='managed' THEN
        INSERT INTO native_voice_canonical_seats VALUES(NEW.room_id,revision,NEW.peer_id) ON CONFLICT DO NOTHING;
      END IF;
      RETURN NEW;
    END $$;
    CREATE TRIGGER fence_legacy_voice_grant BEFORE INSERT ON livekit_gate_credentials
      FOR EACH ROW EXECUTE FUNCTION fence_legacy_voice_grant();
  `);
}

export function down(pgm: MigrationBuilder): void {
  pgm.sql(`
    SET LOCAL lock_timeout = '5s';
    DO $$ BEGIN
      IF EXISTS (SELECT 1 FROM native_voice_owner_transfers WHERE phase != 'retired') THEN
        RAISE EXCEPTION 'Retire managed voice owners before reverting the schema';
      END IF;
    END $$;
    DROP TRIGGER fence_legacy_voice_grant ON livekit_gate_credentials;
    DROP FUNCTION fence_legacy_voice_grant();
    DROP TABLE native_voice_owner_transfers, native_voice_owner_rooms, native_voice_canonical_seats;
    DROP SEQUENCE native_voice_owner_revision;
    ALTER TABLE native_voice_leases DROP COLUMN is_owner;
  `);
}
