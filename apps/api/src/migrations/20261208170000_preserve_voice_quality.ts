import type { MigrationBuilder } from 'node-pg-migrate';

export function up(pgm: MigrationBuilder): void {
  pgm.sql(`
    SET LOCAL lock_timeout = '5s';

    ALTER TABLE metrics_history_guard ADD COLUMN IF NOT EXISTS quality_before timestamptz;

    CREATE TABLE IF NOT EXISTS metrics_voice_quality_days (
      day date NOT NULL,
      definition_version integer NOT NULL,
      timezone text NOT NULL CHECK (timezone = 'Europe/Moscow'),
      as_of timestamptz NOT NULL,
      coverage jsonb NOT NULL,
      totals jsonb NOT NULL,
      breakdowns jsonb NOT NULL,
      PRIMARY KEY (definition_version, day)
    );

    CREATE INDEX IF NOT EXISTS voice_session_samples_at_idx ON voice_session_samples (at);

    CREATE OR REPLACE FUNCTION metrics_require_quality_days(first_day date, last_day date) RETURNS void
      LANGUAGE plpgsql AS $$
    BEGIN
      IF EXISTS (
        SELECT 1
        FROM generate_series(greatest(first_day, DATE '2026-10-15'), last_day, INTERVAL '1 day') AS needed(day)
        WHERE NOT EXISTS (
          SELECT 1 FROM metrics_voice_quality_days
          WHERE definition_version = 1 AND day = needed.day::date
        )
      ) THEN
        RAISE EXCEPTION 'Voice quality history has not been materialized before scrubbing' USING ERRCODE = 'check_violation';
      END IF;
    END;
    $$;

    CREATE OR REPLACE FUNCTION metrics_guard_quality_stay() RETURNS trigger LANGUAGE plpgsql AS $$
    DECLARE
      old_row jsonb := to_jsonb(OLD);
      new_row jsonb := to_jsonb(NEW);
      first_day date := (OLD.joined_at AT TIME ZONE 'Europe/Moscow')::date;
      last_day date := (greatest(OLD.joined_at, OLD.left_at - INTERVAL '1 microsecond')
        AT TIME ZONE 'Europe/Moscow')::date;
    BEGIN
      IF EXISTS (SELECT 1 FROM unnest(ARRAY['room_id', 'client']) AS field
        WHERE old_row->>field IS NOT NULL AND new_row->>field IS NULL)
      THEN
        IF NOT EXISTS (SELECT 1 FROM metrics_history_guard WHERE singleton AND OLD.joined_at < quality_before) THEN
          RAISE EXCEPTION 'Voice quality history has not been materialized before scrubbing' USING ERRCODE = 'check_violation';
        END IF;
        SELECT least(first_day, (min(at) AT TIME ZONE 'Europe/Moscow')::date),
          greatest(last_day, (max(at) AT TIME ZONE 'Europe/Moscow')::date)
          INTO first_day, last_day FROM voice_session_samples WHERE stay_id = OLD.id;
        PERFORM metrics_require_quality_days(first_day, last_day);
      END IF;
      RETURN NEW;
    END;
    $$;

    CREATE OR REPLACE FUNCTION metrics_guard_quality_detail() RETURNS trigger LANGUAGE plpgsql AS $$
    DECLARE
      joined timestamptz;
      left_at timestamptz;
      has_room boolean;
      first_day date;
      last_day date;
    BEGIN
      SELECT s.joined_at, s.left_at, s.room_id IS NOT NULL INTO joined, left_at, has_room
        FROM voice_sessions s WHERE s.id = OLD.stay_id;
      -- A cascade from account or guest erasure runs after the parent is deleted.
      -- Roomless call events are outside the room scrub and supply no quality values.
      IF NOT FOUND OR (TG_TABLE_NAME = 'voice_call_events' AND NOT has_room) THEN
        RETURN OLD;
      END IF;
      IF NOT EXISTS (SELECT 1 FROM metrics_history_guard
        WHERE singleton AND NOT voice_dirty AND joined < voice_before AND joined < quality_before)
      THEN
        RAISE EXCEPTION 'Voice quality history has not been materialized before scrubbing' USING ERRCODE = 'check_violation';
      END IF;
      IF TG_TABLE_NAME = 'voice_session_samples' THEN
        first_day := (OLD.at AT TIME ZONE 'Europe/Moscow')::date;
        PERFORM metrics_require_quality_days(first_day, first_day);
      ELSE
        first_day := (joined AT TIME ZONE 'Europe/Moscow')::date;
        last_day := (greatest(joined, left_at - INTERVAL '1 microsecond') AT TIME ZONE 'Europe/Moscow')::date;
        PERFORM metrics_require_quality_days(first_day, last_day);
      END IF;
      RETURN OLD;
    END;
    $$;

    CREATE OR REPLACE FUNCTION metrics_mark_late_quality_stay() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      UPDATE metrics_voice_quality_days SET coverage = coverage || jsonb_build_object(
        'partial', true, 'late_records', coalesce((coverage->>'late_records')::integer, 0) + 1
      ) WHERE definition_version = 1
        AND day BETWEEN (NEW.joined_at AT TIME ZONE 'Europe/Moscow')::date AND
          (greatest(NEW.joined_at, NEW.left_at - INTERVAL '1 microsecond') AT TIME ZONE 'Europe/Moscow')::date;
      RETURN NEW;
    END;
    $$;

    DROP TRIGGER IF EXISTS metrics_guard_quality_stay ON voice_sessions;
    CREATE TRIGGER metrics_guard_quality_stay BEFORE UPDATE ON voice_sessions
      FOR EACH ROW EXECUTE FUNCTION metrics_guard_quality_stay();
    DROP TRIGGER IF EXISTS metrics_guard_quality_sample ON voice_session_samples;
    CREATE TRIGGER metrics_guard_quality_sample BEFORE DELETE ON voice_session_samples
      FOR EACH ROW EXECUTE FUNCTION metrics_guard_quality_detail();
    DROP TRIGGER IF EXISTS metrics_guard_quality_event ON voice_call_events;
    CREATE TRIGGER metrics_guard_quality_event BEFORE DELETE ON voice_call_events
      FOR EACH ROW EXECUTE FUNCTION metrics_guard_quality_detail();
    DROP TRIGGER IF EXISTS metrics_mark_late_quality_stay ON voice_sessions;
    CREATE TRIGGER metrics_mark_late_quality_stay AFTER INSERT ON voice_sessions
      FOR EACH ROW EXECUTE FUNCTION metrics_mark_late_quality_stay();
  `);
}

export function down(): void {
  // Keep the daily snapshots, source index and scrub protection across rollback.
}
