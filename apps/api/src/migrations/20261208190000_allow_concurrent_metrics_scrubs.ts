import type { MigrationBuilder } from 'node-pg-migrate';

export function up(pgm: MigrationBuilder): void {
  pgm.sql(`
    SET LOCAL lock_timeout = '5s';

    ALTER TABLE voice_sessions ADD COLUMN IF NOT EXISTS metrics_quality_late boolean NOT NULL DEFAULT false;
    ALTER TABLE metrics_conversion_coverage ADD COLUMN IF NOT EXISTS auxiliary_captures integer NOT NULL DEFAULT 0;
    ALTER TABLE metrics_history_guard
      ADD COLUMN IF NOT EXISTS voice_as_of timestamptz,
      ADD COLUMN IF NOT EXISTS activity_as_of timestamptz;
    UPDATE metrics_history_guard SET
      voice_as_of = CASE WHEN voice_before IS NOT NULL THEN coalesce(voice_as_of, as_of) END,
      activity_as_of = CASE WHEN activity_before IS NOT NULL THEN coalesce(activity_as_of, as_of) END;
    CREATE INDEX IF NOT EXISTS metrics_person_milestones_first_seen_at ON metrics_person_milestones (first_seen_at);
    CREATE INDEX IF NOT EXISTS voice_sessions_metrics_pending ON voice_sessions (left_at) WHERE metrics_late;
    CREATE INDEX IF NOT EXISTS user_activity_days_metrics_pending ON user_activity_days (day) WHERE metrics_late;

    -- Writers share the key and never wait for the exclusive maintenance lock.
    -- A row outside the maintenance snapshot waits for the next sweep.
    CREATE OR REPLACE FUNCTION metrics_invalidate_history_guard() RETURNS trigger LANGUAGE plpgsql AS $$
    DECLARE
      racing boolean := NOT pg_try_advisory_xact_lock_shared(hashtext('voice-room:metrics-history'));
      detail_day date;
    BEGIN
      IF TG_TABLE_NAME = 'voice_sessions' THEN
        detail_day := (NEW.joined_at AT TIME ZONE 'Europe/Moscow')::date;
        NEW.metrics_quality_late := racing;
        NEW.metrics_late := racing OR coalesce(detail_day <= greatest(
          (SELECT max(week) + 6 FROM metrics_live_group_weeks),
          (SELECT max(day) FROM metrics_meaningful_days),
          (SELECT max(week) + 34 FROM metrics_retention_weeks)
        ), false) OR EXISTS (SELECT 1 FROM metrics_history_guard
          WHERE singleton AND (NEW.joined_at < voice_before OR detail_day < activity_before));
      ELSE
        NEW.metrics_late := racing OR coalesce(NEW.day <= greatest(
          (SELECT max(day) FROM metrics_connected_days),
          (SELECT max(week) + 6 FROM metrics_retention_weeks)
        ), false) OR EXISTS (SELECT 1 FROM metrics_history_guard WHERE singleton AND NEW.day < activity_before);
      END IF;
      RETURN NEW;
    END;
    $$;

    DROP TRIGGER IF EXISTS metrics_invalidate_voice_history ON voice_sessions;
    CREATE TRIGGER metrics_invalidate_voice_history BEFORE INSERT ON voice_sessions
      FOR EACH ROW EXECUTE FUNCTION metrics_invalidate_history_guard();
    DROP TRIGGER IF EXISTS metrics_invalidate_activity_history ON user_activity_days;
    CREATE TRIGGER metrics_invalidate_activity_history BEFORE INSERT ON user_activity_days
      FOR EACH ROW EXECUTE FUNCTION metrics_invalidate_history_guard();

    -- Read row fields without a composite-type dependency on the source
    -- table, which older migrations can still remove during rollback.
    CREATE OR REPLACE FUNCTION metrics_voice_scrub_completed(stay jsonb, observed_at timestamptz)
      RETURNS boolean LANGUAGE sql STABLE AS $$
      WITH presence AS (
        SELECT id, room_id, user_id, guest_id, left_at,
          CASE WHEN metrics_admission_tracked
          THEN metrics_admitted_at ELSE coalesce(metrics_admitted_at, joined_at) END AS joined,
          coalesce(metrics_left_at, left_at) AS ended,
          coalesce(metrics_room_kind, (SELECT kind FROM rooms WHERE id = input.room_id), room_kind, 'unknown') AS kind,
          ((observed_at - INTERVAL '168 hours') AT TIME ZONE 'Europe/Moscow')::date AS closed_through
        FROM jsonb_to_record(stay) AS input(
          id uuid, room_id text, user_id text, guest_id uuid, joined_at timestamptz, left_at timestamptz,
          metrics_admission_tracked boolean, metrics_admitted_at timestamptz, metrics_left_at timestamptz,
          metrics_room_kind text, room_kind text
        )
      ), periods AS (
        SELECT presence.*,
          (joined AT TIME ZONE 'Europe/Moscow')::date AS first_day,
          (greatest(joined, ended - INTERVAL '1 microsecond') AT TIME ZONE 'Europe/Moscow')::date AS last_day
        FROM presence
      )
      SELECT left_at <= observed_at
        AND (joined IS NULL OR last_day < closed_through)
        AND NOT EXISTS (SELECT 1 FROM voice_session_samples
          WHERE stay_id = periods.id AND at >= closed_through::timestamp AT TIME ZONE 'Europe/Moscow')
        AND (joined IS NULL OR room_id IS NULL OR kind IN ('call', 'meet')
          OR date_trunc('week', last_day::timestamp)::date + 7 <= closed_through)
        AND (joined IS NULL OR kind = 'meet' OR coalesce(user_id, guest_id::text) IS NULL
          OR (date_trunc('week', first_day::timestamp)::date + 35 <= closed_through
            AND (ended < joined + INTERVAL '1 minute'
              OR greatest(last_day, ((joined + INTERVAL '1 minute') AT TIME ZONE 'Europe/Moscow')::date)
                + 30 <= closed_through)))
      FROM periods;
    $$;

    CREATE OR REPLACE FUNCTION metrics_guard_completed_voice_scrub() RETURNS trigger LANGUAGE plpgsql AS $$
    DECLARE
      old_row jsonb := to_jsonb(OLD);
      new_row jsonb := to_jsonb(NEW);
      scrub_room boolean;
      scrub_account boolean;
    BEGIN
      scrub_room := EXISTS (SELECT 1 FROM unnest(ARRAY['room_id','guest_id']) AS field
        WHERE old_row->>field IS NOT NULL AND new_row->>field IS NULL);
      scrub_account := EXISTS (SELECT 1 FROM unnest(ARRAY['user_id','client','os','browser','desktop_version']) AS field
        WHERE old_row->>field IS NOT NULL AND new_row->>field IS NULL);
      IF NOT (scrub_room OR scrub_account) THEN RETURN NEW; END IF;
      IF OLD.metrics_late OR NOT EXISTS (SELECT 1 FROM metrics_history_guard WHERE singleton
          AND (NOT scrub_room OR metrics_voice_scrub_completed(old_row, coalesce(voice_as_of, as_of)))
          AND (NOT scrub_account OR metrics_voice_scrub_completed(old_row, coalesce(activity_as_of, as_of))))
      THEN
        RAISE EXCEPTION 'Voice history has not been materialized before scrubbing this stay' USING ERRCODE = 'check_violation';
      END IF;
      RETURN NEW;
    END;
    $$;

    DROP TRIGGER IF EXISTS metrics_guard_voice_completed ON voice_sessions;
    CREATE TRIGGER metrics_guard_voice_completed BEFORE UPDATE ON voice_sessions
      FOR EACH ROW EXECUTE FUNCTION metrics_guard_completed_voice_scrub();

    CREATE OR REPLACE FUNCTION metrics_guard_activity_scrub() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF EXISTS (SELECT 1 FROM users WHERE id = OLD.user_id AND to_jsonb(users)->>'deleted_at' IS NULL) THEN
        IF OLD.metrics_late OR NOT EXISTS (SELECT 1 FROM metrics_history_guard
          WHERE singleton AND NOT activity_dirty AND OLD.day < activity_before
            AND OLD.day + 30 <= ((coalesce(activity_as_of, as_of) - INTERVAL '168 hours') AT TIME ZONE 'Europe/Moscow')::date)
        THEN
          RAISE EXCEPTION 'Account activity has not been materialized before scrubbing' USING ERRCODE = 'check_violation';
        END IF;
        UPDATE metrics_history_guard SET marks_scrubbed_through = OLD.day
          WHERE singleton AND (marks_scrubbed_through IS NULL OR marks_scrubbed_through < OLD.day);
      END IF;
      RETURN OLD;
    END;
    $$;

    CREATE OR REPLACE FUNCTION metrics_guard_quality_detail() RETURNS trigger LANGUAGE plpgsql AS $$
    DECLARE
      stay voice_sessions%ROWTYPE;
      joined timestamptz;
      ended timestamptz;
    BEGIN
      SELECT * INTO stay FROM voice_sessions WHERE id = OLD.stay_id;
      IF NOT FOUND OR (TG_TABLE_NAME = 'voice_call_events' AND stay.room_id IS NULL) THEN
        RETURN OLD;
      END IF;
      IF stay.metrics_late OR NOT EXISTS (SELECT 1 FROM metrics_history_guard WHERE singleton AND NOT voice_dirty
        AND stay.joined_at < voice_before AND stay.joined_at < quality_before
        AND metrics_voice_scrub_completed(to_jsonb(stay), coalesce(voice_as_of, as_of)))
      THEN
        RAISE EXCEPTION 'Voice quality history has not been materialized before scrubbing' USING ERRCODE = 'check_violation';
      END IF;
      IF TG_TABLE_NAME = 'voice_session_samples' THEN
        PERFORM metrics_require_quality_days((OLD.at AT TIME ZONE 'Europe/Moscow')::date,
          (OLD.at AT TIME ZONE 'Europe/Moscow')::date);
      ELSE
        joined := CASE WHEN stay.metrics_admission_tracked
          THEN stay.metrics_admitted_at ELSE coalesce(stay.metrics_admitted_at, stay.joined_at) END;
        IF joined IS NOT NULL THEN
          ended := greatest(joined, coalesce(stay.metrics_left_at, stay.left_at) - INTERVAL '1 microsecond');
          PERFORM metrics_require_quality_days((joined AT TIME ZONE 'Europe/Moscow')::date,
            (ended AT TIME ZONE 'Europe/Moscow')::date);
        END IF;
      END IF;
      RETURN OLD;
    END;
    $$;

    CREATE OR REPLACE FUNCTION metrics_guard_quality_stay() RETURNS trigger LANGUAGE plpgsql AS $$
    DECLARE
      old_row jsonb := to_jsonb(OLD);
      new_row jsonb := to_jsonb(NEW);
      joined timestamptz := CASE WHEN OLD.metrics_admission_tracked
        THEN OLD.metrics_admitted_at ELSE coalesce(OLD.metrics_admitted_at, OLD.joined_at) END;
      ended timestamptz := greatest(joined, coalesce(OLD.metrics_left_at, OLD.left_at) - INTERVAL '1 microsecond');
      first_day date;
      last_day date;
    BEGIN
      IF EXISTS (SELECT 1 FROM unnest(ARRAY['room_id','client']) AS field
        WHERE old_row->>field IS NOT NULL AND new_row->>field IS NULL)
      THEN
        IF NOT EXISTS (SELECT 1 FROM metrics_history_guard WHERE singleton AND OLD.joined_at < quality_before) THEN
          RAISE EXCEPTION 'Voice quality history has not been materialized before scrubbing' USING ERRCODE = 'check_violation';
        END IF;
        SELECT least((joined AT TIME ZONE 'Europe/Moscow')::date, (min(at) AT TIME ZONE 'Europe/Moscow')::date),
          greatest((CASE WHEN joined IS NOT NULL THEN ended END AT TIME ZONE 'Europe/Moscow')::date,
            (max(at) AT TIME ZONE 'Europe/Moscow')::date)
          INTO first_day, last_day FROM voice_session_samples WHERE stay_id = OLD.id;
        IF first_day IS NOT NULL THEN
          PERFORM metrics_require_quality_days(first_day, last_day);
        END IF;
      END IF;
      RETURN NEW;
    END;
    $$;

    CREATE OR REPLACE FUNCTION metrics_mark_late_quality_stay() RETURNS trigger LANGUAGE plpgsql AS $$
    DECLARE
      joined timestamptz := CASE WHEN NEW.metrics_admission_tracked
        THEN NEW.metrics_admitted_at ELSE coalesce(NEW.metrics_admitted_at, NEW.joined_at) END;
      ended timestamptz := greatest(joined, coalesce(NEW.metrics_left_at, NEW.left_at) - INTERVAL '1 microsecond');
    BEGIN
      IF NEW.metrics_quality_late OR joined IS NULL THEN RETURN NEW; END IF;
      UPDATE metrics_voice_quality_days SET coverage = coverage || jsonb_build_object(
        'partial', true, 'late_records', coalesce((coverage->>'late_records')::integer, 0) + 1
      ) WHERE definition_version = 1 AND day BETWEEN (joined AT TIME ZONE 'Europe/Moscow')::date
        AND (ended AT TIME ZONE 'Europe/Moscow')::date;
      RETURN NEW;
    END;
    $$;
  `);
}

export function down(): void {
  // Keep the row-level scrub guard and pending markers for older writers.
}
