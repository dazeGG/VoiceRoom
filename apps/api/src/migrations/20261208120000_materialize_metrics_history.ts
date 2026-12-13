import type { MigrationBuilder } from 'node-pg-migrate';

export function up(pgm: MigrationBuilder): void {
  pgm.sql(`
    SET LOCAL lock_timeout = '5s';

    ALTER TABLE voice_sessions
      ADD COLUMN IF NOT EXISTS metrics_room_kind text
        CHECK (metrics_room_kind IN ('static_main', 'temporary_main', 'widget', 'call', 'meet')),
      ADD COLUMN IF NOT EXISTS metrics_late boolean NOT NULL DEFAULT false;
    ALTER TABLE user_activity_days ADD COLUMN IF NOT EXISTS metrics_late boolean NOT NULL DEFAULT false;

    CREATE TABLE IF NOT EXISTS metrics_person_milestones (
      namespace text NOT NULL CHECK (namespace IN ('account', 'guest')),
      person_id text NOT NULL,
      first_seen_at timestamptz NOT NULL,
      first_voice_at timestamptz,
      registered_at timestamptz,
      last_seen_at timestamptz NOT NULL,
      coverage_partial boolean NOT NULL,
      source_from timestamptz NOT NULL,
      source_through timestamptz NOT NULL,
      PRIMARY KEY (namespace, person_id)
    );

    CREATE TABLE IF NOT EXISTS metrics_guest_erasures (
      guest_hash bytea PRIMARY KEY CHECK (octet_length(guest_hash) = 32),
      erased_at timestamptz NOT NULL
    );

    -- Older writers insert samples and events after the stay. Discard it at commit
    -- so the foreign keys work throughout the batch and cascade on deletion.
    CREATE OR REPLACE FUNCTION metrics_discard_erased_guest_stay() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF to_jsonb(NEW)->>'user_id' IS NULL AND EXISTS (
        SELECT 1 FROM metrics_guest_erasures
        WHERE guest_hash = sha256(convert_to(lower(to_jsonb(NEW)->>'guest_id'), 'UTF8'))
          AND NEW.joined_at < erased_at
      ) THEN
        DELETE FROM voice_sessions AS stay WHERE stay.id = NEW.id AND stay.user_id IS NULL;
      END IF;
      RETURN NULL;
    END;
    $$;

    DROP TRIGGER IF EXISTS metrics_discard_erased_guest_stay ON voice_sessions;
    CREATE CONSTRAINT TRIGGER metrics_discard_erased_guest_stay AFTER INSERT ON voice_sessions
      DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION metrics_discard_erased_guest_stay();

    CREATE TABLE IF NOT EXISTS metrics_live_group_weeks (
      week date NOT NULL,
      definition_version integer NOT NULL,
      timezone text NOT NULL,
      as_of timestamptz NOT NULL,
      coverage jsonb NOT NULL,
      room_count integer NOT NULL,
      people_count integer NOT NULL,
      overlap_seconds double precision NOT NULL,
      room_kinds jsonb NOT NULL,
      unknown_person_stays integer NOT NULL,
      unknown_person_seconds double precision NOT NULL,
      PRIMARY KEY (week, definition_version)
    );

    CREATE TABLE IF NOT EXISTS metrics_meaningful_days (
      day date NOT NULL,
      definition_version integer NOT NULL,
      timezone text NOT NULL,
      as_of timestamptz NOT NULL,
      coverage jsonb NOT NULL,
      dau integer NOT NULL,
      wau integer NOT NULL,
      mau integer NOT NULL,
      account_dau integer NOT NULL,
      account_wau integer NOT NULL,
      account_mau integer NOT NULL,
      actions jsonb NOT NULL,
      PRIMARY KEY (day, definition_version)
    );

    CREATE TABLE IF NOT EXISTS metrics_connected_days (
      day date NOT NULL,
      definition_version integer NOT NULL,
      timezone text NOT NULL,
      as_of timestamptz NOT NULL,
      coverage jsonb NOT NULL,
      wau integer NOT NULL,
      mau integer NOT NULL,
      PRIMARY KEY (day, definition_version)
    );

    CREATE TABLE IF NOT EXISTS metrics_retention_weeks (
      week date NOT NULL,
      definition_version integer NOT NULL,
      timezone text NOT NULL,
      as_of timestamptz NOT NULL,
      coverage jsonb NOT NULL,
      cohort_size integer NOT NULL,
      w1 integer,
      w2 integer,
      w4 integer,
      PRIMARY KEY (week, definition_version)
    );

    CREATE TABLE IF NOT EXISTS metrics_history_guard (
      singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
      voice_before timestamptz,
      activity_before date,
      voice_dirty boolean NOT NULL DEFAULT false,
      activity_dirty boolean NOT NULL DEFAULT false,
      as_of timestamptz NOT NULL,
      rooms_scrubbed_through timestamptz,
      accounts_scrubbed_through timestamptz,
      marks_scrubbed_through date
    );

    CREATE OR REPLACE FUNCTION metrics_guard_voice_scrub() RETURNS trigger LANGUAGE plpgsql AS $$
    DECLARE
      room_cutoff timestamptz;
      account_cutoff timestamptz;
      old_row jsonb := to_jsonb(OLD);
      new_row jsonb := to_jsonb(NEW);
      scrub_room boolean;
      scrub_account boolean;
    BEGIN
      -- Field names keep the persistent trigger independent of columns dropped
      -- by deeper historical rollbacks. Missing columns compare as null.
      scrub_room := EXISTS (SELECT 1 FROM unnest(ARRAY['room_id', 'guest_id']) AS field
        WHERE old_row->>field IS NOT NULL AND new_row->>field IS NULL);
      scrub_account := EXISTS (SELECT 1 FROM unnest(ARRAY['user_id', 'client', 'os', 'browser', 'desktop_version']) AS field
        WHERE old_row->>field IS NOT NULL AND new_row->>field IS NULL);
      IF NOT (scrub_room OR scrub_account) THEN
        RETURN NEW;
      END IF;
      SELECT CASE WHEN NOT voice_dirty THEN voice_before END,
        CASE WHEN NOT activity_dirty THEN activity_before::timestamp AT TIME ZONE 'Europe/Moscow' END
        INTO room_cutoff, account_cutoff FROM metrics_history_guard WHERE singleton;
      IF scrub_room THEN
        IF room_cutoff IS NULL OR OLD.joined_at >= room_cutoff THEN
          RAISE EXCEPTION 'Voice history has not been materialized before room or guest scrubbing' USING ERRCODE = 'check_violation';
        END IF;
        UPDATE metrics_history_guard SET rooms_scrubbed_through = OLD.joined_at
          WHERE singleton AND (rooms_scrubbed_through IS NULL OR rooms_scrubbed_through < OLD.joined_at);
      END IF;
      IF scrub_account THEN
        IF account_cutoff IS NULL OR OLD.joined_at >= account_cutoff THEN
          RAISE EXCEPTION 'Voice history has not been materialized before account scrubbing' USING ERRCODE = 'check_violation';
        END IF;
        UPDATE metrics_history_guard SET accounts_scrubbed_through = OLD.joined_at
          WHERE singleton AND (accounts_scrubbed_through IS NULL OR accounts_scrubbed_through < OLD.joined_at);
      END IF;
      RETURN NEW;
    END;
    $$;

    DROP TRIGGER IF EXISTS metrics_guard_voice_scrub ON voice_sessions;
    CREATE TRIGGER metrics_guard_voice_scrub
      BEFORE UPDATE ON voice_sessions
      FOR EACH ROW EXECUTE FUNCTION metrics_guard_voice_scrub();

    CREATE OR REPLACE FUNCTION metrics_guard_activity_scrub() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF EXISTS (SELECT 1 FROM users WHERE id = OLD.user_id AND to_jsonb(users)->>'deleted_at' IS NULL) THEN
        IF NOT EXISTS (SELECT 1 FROM metrics_history_guard WHERE singleton AND NOT activity_dirty AND OLD.day < activity_before) THEN
          RAISE EXCEPTION 'Account activity has not been materialized before scrubbing' USING ERRCODE = 'check_violation';
        END IF;
        UPDATE metrics_history_guard SET marks_scrubbed_through = OLD.day
          WHERE singleton AND (marks_scrubbed_through IS NULL OR marks_scrubbed_through < OLD.day);
      END IF;
      RETURN OLD;
    END;
    $$;

    DROP TRIGGER IF EXISTS metrics_guard_activity_scrub ON user_activity_days;
    CREATE CONSTRAINT TRIGGER metrics_guard_activity_scrub AFTER DELETE ON user_activity_days
      DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION metrics_guard_activity_scrub();

    -- Older releases write the same source records. Mark potential late input
    -- once, including events beyond the scrub cutoff that roll into frozen rows.
    CREATE OR REPLACE FUNCTION metrics_invalidate_history_guard() RETURNS trigger LANGUAGE plpgsql AS $$
    DECLARE
      detail_day date;
      affects_frozen boolean;
    BEGIN
      IF NOT EXISTS (SELECT 1 FROM metrics_history_guard WHERE singleton) THEN
        RETURN NEW;
      END IF;
      IF TG_TABLE_NAME = 'voice_sessions' THEN
        detail_day := (NEW.joined_at AT TIME ZONE 'Europe/Moscow')::date;
        SELECT coalesce(detail_day <= greatest(
          (SELECT max(week) + 6 FROM metrics_live_group_weeks),
          (SELECT max(day) FROM metrics_meaningful_days),
          (SELECT max(week) + 34 FROM metrics_retention_weeks)
        ), false) INTO affects_frozen;
        IF affects_frozen THEN
          UPDATE voice_sessions SET metrics_late = true WHERE id = NEW.id;
        END IF;
        UPDATE metrics_history_guard SET
          voice_dirty = voice_dirty OR affects_frozen OR COALESCE(NEW.joined_at < voice_before, false),
          activity_dirty = activity_dirty OR COALESCE(detail_day < activity_before, false)
        WHERE singleton AND ((NOT voice_dirty AND (affects_frozen OR NEW.joined_at < voice_before))
          OR (NOT activity_dirty AND detail_day < activity_before));
      ELSE
        SELECT coalesce(NEW.day <= greatest(
          (SELECT max(day) FROM metrics_connected_days),
          (SELECT max(week) + 6 FROM metrics_retention_weeks)
        ), false) INTO affects_frozen;
        IF affects_frozen THEN
          UPDATE user_activity_days SET metrics_late = true WHERE user_id = NEW.user_id AND day = NEW.day;
        END IF;
        UPDATE metrics_history_guard SET activity_dirty = true
        WHERE singleton AND NOT activity_dirty AND (affects_frozen OR NEW.day < activity_before);
      END IF;
      RETURN NEW;
    END;
    $$;

    DROP TRIGGER IF EXISTS metrics_invalidate_voice_history ON voice_sessions;
    CREATE TRIGGER metrics_invalidate_voice_history AFTER INSERT ON voice_sessions
      FOR EACH ROW EXECUTE FUNCTION metrics_invalidate_history_guard();
    DROP TRIGGER IF EXISTS metrics_invalidate_activity_history ON user_activity_days;
    CREATE TRIGGER metrics_invalidate_activity_history AFTER INSERT ON user_activity_days
      FOR EACH ROW EXECUTE FUNCTION metrics_invalidate_history_guard();

    -- Previous app releases also anonymize the user row on erasure.
    CREATE OR REPLACE FUNCTION metrics_erase_account_milestone() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF TG_OP = 'DELETE' OR (to_jsonb(OLD)->>'deleted_at' IS NULL AND to_jsonb(NEW)->>'deleted_at' IS NOT NULL) THEN
        DELETE FROM metrics_person_milestones WHERE namespace = 'account' AND person_id = OLD.id;
      END IF;
      RETURN NULL;
    END;
    $$;

    DROP TRIGGER IF EXISTS metrics_erase_account_milestone ON users;
    CREATE TRIGGER metrics_erase_account_milestone AFTER UPDATE ON users
      FOR EACH ROW
      EXECUTE FUNCTION metrics_erase_account_milestone();
    DROP TRIGGER IF EXISTS metrics_erase_deleted_account_milestone ON users;
    CREATE TRIGGER metrics_erase_deleted_account_milestone AFTER DELETE ON users
      FOR EACH ROW EXECUTE FUNCTION metrics_erase_account_milestone();
  `);
}

export function down(): void {
  // The previous API uses named columns and tolerates the additive schema.
  // Keep the frozen history and its scrub and erasure protection on rollback.
  // The migration runner removes only the catalog entry.
}
