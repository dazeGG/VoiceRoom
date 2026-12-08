import type { MigrationBuilder } from 'node-pg-migrate';

export function up(pgm: MigrationBuilder): void {
  pgm.sql(`
    SET LOCAL lock_timeout = '5s';

    ALTER TABLE voice_sessions ADD COLUMN IF NOT EXISTS metrics_left_at timestamptz;
    ALTER TABLE metrics_person_milestones
      ADD COLUMN IF NOT EXISTS account_first_seen_at timestamptz,
      ADD COLUMN IF NOT EXISTS account_last_seen_at timestamptz,
      ADD COLUMN IF NOT EXISTS account_source_from timestamptz,
      ADD COLUMN IF NOT EXISTS account_source_through timestamptz;

    CREATE TABLE IF NOT EXISTS metrics_guest_sightings (
      guest_id uuid PRIMARY KEY,
      first_seen_at timestamptz NOT NULL,
      at timestamptz NOT NULL
    );
    CREATE INDEX IF NOT EXISTS metrics_guest_sightings_at ON metrics_guest_sightings (at);

    CREATE TABLE IF NOT EXISTS metrics_guest_intake_days (
      day date NOT NULL,
      address_key text NOT NULL,
      identities integer NOT NULL,
      PRIMARY KEY (day, address_key)
    );

    -- Recover the account-owned baseline for rows from the older writer.
    -- Unlinked accounts never inherited guest values.
    UPDATE metrics_person_milestones AS account
    SET account_first_seen_at = CASE WHEN link.guest_id IS NULL THEN account.first_seen_at ELSE u.created_at END,
        account_last_seen_at = CASE WHEN link.guest_id IS NULL THEN account.last_seen_at
          ELSE greatest(u.created_at, own.at) END,
        account_source_from = CASE WHEN link.guest_id IS NULL THEN account.source_from ELSE u.created_at END,
        account_source_through = CASE WHEN link.guest_id IS NULL THEN account.source_through
          ELSE greatest(u.created_at, own.at) END
    FROM users AS u
    LEFT JOIN metrics_strong_links AS link ON link.account_id = u.id
    LEFT JOIN LATERAL (
      SELECT max(at) AS at FROM (
        SELECT at FROM metrics_entry_sources WHERE namespace = 'account' AND person_id = u.id
        UNION ALL SELECT at FROM metrics_link_opens WHERE namespace = 'account' AND person_id = u.id
        UNION ALL SELECT left_at FROM voice_sessions WHERE user_id = u.id
      ) AS observations
    ) AS own ON true
    WHERE account.namespace = 'account' AND account.person_id = u.id AND account.account_first_seen_at IS NULL;

    -- The older capture promoted passive guests. Move recent rows with no
    -- evidence of a confirmed action back to detail. Keep historical rows
    -- whose action evidence may have been scrubbed already.
    WITH passive AS (
      DELETE FROM metrics_person_milestones AS guest
      WHERE guest.namespace = 'guest' AND guest.first_voice_at IS NULL
        AND guest.first_seen_at >= now() - interval '90 days'
        AND NOT EXISTS (SELECT 1 FROM metrics_link_opens WHERE namespace = 'guest' AND person_id = guest.person_id)
        AND NOT EXISTS (SELECT 1 FROM metrics_room_creators WHERE namespace = 'guest' AND person_id = guest.person_id)
        AND NOT EXISTS (SELECT 1 FROM metrics_guest_messages WHERE guest_id::text = guest.person_id)
        AND NOT EXISTS (SELECT 1 FROM metrics_strong_links WHERE guest_id::text = guest.person_id)
      RETURNING person_id, first_seen_at, last_seen_at
    )
    INSERT INTO metrics_guest_sightings (guest_id, first_seen_at, at)
    SELECT person_id::uuid, first_seen_at, last_seen_at FROM passive
    ON CONFLICT (guest_id) DO UPDATE SET
      first_seen_at = least(metrics_guest_sightings.first_seen_at, excluded.first_seen_at),
      at = greatest(metrics_guest_sightings.at, excluded.at);

    CREATE OR REPLACE FUNCTION metrics_guard_conversion_scrub() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF current_setting('voiceroom.metrics_erasure', true) IS DISTINCT FROM 'on'
        AND NOT EXISTS (SELECT 1 FROM metrics_history_guard WHERE singleton AND OLD.at < conversion_before)
      THEN
        RAISE EXCEPTION 'Conversion history has not been materialized before scrubbing' USING ERRCODE = 'check_violation';
      END IF;
      RETURN OLD;
    END;
    $$;

    DROP TRIGGER IF EXISTS metrics_guard_conversion_scrub ON metrics_guest_sightings;
    CREATE TRIGGER metrics_guard_conversion_scrub BEFORE DELETE ON metrics_guest_sightings
      FOR EACH ROW EXECUTE FUNCTION metrics_guard_conversion_scrub();

    CREATE OR REPLACE FUNCTION metrics_erase_account_conversion() RETURNS trigger LANGUAGE plpgsql AS $$
    DECLARE
      previous_mode text := current_setting('voiceroom.metrics_erasure', true);
    BEGIN
      IF TG_OP = 'DELETE' OR (to_jsonb(OLD)->>'deleted_at' IS NULL AND to_jsonb(NEW)->>'deleted_at' IS NOT NULL) THEN
        PERFORM set_config('voiceroom.metrics_erasure', 'on', true);
        DELETE FROM metrics_link_opens WHERE namespace = 'account' AND person_id = OLD.id::text;
        DELETE FROM metrics_voice_attempts WHERE namespace = 'account' AND person_id = OLD.id::text;
        DELETE FROM metrics_room_creators WHERE namespace = 'account' AND person_id = OLD.id::text;
        DELETE FROM metrics_entry_sources WHERE namespace = 'account' AND person_id = OLD.id::text;
        DELETE FROM metrics_registration_sources WHERE account_id = OLD.id;
        DELETE FROM metrics_weak_links WHERE account_id = OLD.id;
        DELETE FROM metrics_strong_links WHERE account_id = OLD.id;
        PERFORM set_config('voiceroom.metrics_erasure', coalesce(previous_mode, ''), true);
      END IF;
      IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
      RETURN NEW;
    END;
    $$;

    DROP TRIGGER IF EXISTS metrics_erase_account_conversion ON users;
    CREATE TRIGGER metrics_erase_account_conversion BEFORE UPDATE OR DELETE ON users
      FOR EACH ROW EXECUTE FUNCTION metrics_erase_account_conversion();
  `);
}

export function down(): void {
  // Keep the detail, account-owned milestones and mandatory erasure/scrub guard.
}
