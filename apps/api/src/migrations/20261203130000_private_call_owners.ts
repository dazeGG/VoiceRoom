import type {MigrationBuilder} from 'node-pg-migrate';

export function up(pgm:MigrationBuilder):void {
  pgm.sql(`
    SET LOCAL lock_timeout='5s';
    ALTER TABLE room_rings ADD COLUMN private_owner_fresh boolean NOT NULL DEFAULT false,
      ADD COLUMN private_caller_browser_peer_id text, ADD COLUMN private_recipient_browser_peer_id text;
    ALTER TABLE room_rings ALTER COLUMN private_owner_fresh SET DEFAULT true;
    CREATE TABLE private_call_canonical_seats (
      room_id varchar(48) NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
      peer_id text NOT NULL,
      PRIMARY KEY(room_id,peer_id)
    );
    CREATE TABLE private_call_owners (
      id uuid PRIMARY KEY, call_id uuid NOT NULL REFERENCES room_rings(id) ON DELETE CASCADE, room_id varchar(48) NOT NULL,
      account_id text NOT NULL, peer_id text NOT NULL, remote_peer_id text NOT NULL,
      browser_peer_id text NOT NULL, session_hash text NOT NULL, transport_id text NOT NULL, seat_proof_hash text NOT NULL, operation_id uuid NOT NULL,
      issued_at timestamptz NOT NULL, expires_at timestamptz NOT NULL, principal_epoch integer NOT NULL,
      phase text NOT NULL CHECK(phase IN ('ready','granting','active','retiring','retired','rotated')),
      forwarded_at timestamptz, participant_sid text, UNIQUE (room_id,peer_id), UNIQUE (call_id,account_id)
    );
    CREATE FUNCTION fence_private_call_grant() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      PERFORM 1 FROM rooms WHERE id=NEW.room_id AND kind='call' FOR NO KEY UPDATE;
      IF NOT FOUND THEN RETURN NEW; END IF;
      IF EXISTS(SELECT 1 FROM private_call_owners o WHERE o.id::text=NEW.id AND
        o.room_id=NEW.room_id AND o.peer_id=NEW.peer_id AND o.account_id=NEW.principal_id AND
        o.principal_epoch=NEW.principal_epoch AND o.phase='ready') THEN RETURN NEW; END IF;
      IF EXISTS(SELECT 1 FROM private_call_owners o WHERE o.room_id=NEW.room_id AND o.peer_id=NEW.peer_id) THEN
        RAISE EXCEPTION 'Private call seat requires confirmed browser rotation';
      END IF;
      IF position('#' in NEW.peer_id)=0 THEN
        INSERT INTO private_call_canonical_seats(room_id,peer_id) VALUES(NEW.room_id,NEW.peer_id) ON CONFLICT DO NOTHING;
      END IF;
      RETURN NEW;
    END $$;
    CREATE TRIGGER fence_private_call_grant BEFORE INSERT ON livekit_gate_credentials
       FOR EACH ROW EXECUTE FUNCTION fence_private_call_grant();
  `);
}
export function down(pgm:MigrationBuilder):void {
  pgm.sql(`
    SET LOCAL lock_timeout='5s';
    DO $$ BEGIN
      IF EXISTS(SELECT 1 FROM private_call_owners o JOIN room_rings r ON r.id=o.call_id WHERE r.call_phase!='closed') THEN
        RAISE EXCEPTION 'Close managed private calls before downgrading';
      END IF;
    END $$;
    DROP TRIGGER fence_private_call_grant ON livekit_gate_credentials;
    DROP FUNCTION fence_private_call_grant();
    DROP TABLE private_call_canonical_seats,private_call_owners;
    ALTER TABLE room_rings DROP COLUMN private_caller_browser_peer_id,DROP COLUMN private_recipient_browser_peer_id,DROP COLUMN private_owner_fresh;
  `);
}
