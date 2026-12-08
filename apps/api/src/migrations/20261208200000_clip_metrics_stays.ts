import type { MigrationBuilder } from 'node-pg-migrate';
import { METRICS_MAX_STAY_DAYS } from '../domains/admin/metrics-calendar.policy.ts';

export function up(pgm: MigrationBuilder): void {
  pgm.sql(`
    SET LOCAL lock_timeout = '5s';

    CREATE OR REPLACE FUNCTION metrics_clipped_stay_end(start_at timestamptz, end_at timestamptz)
      RETURNS timestamptz LANGUAGE sql IMMUTABLE STRICT AS $$
      SELECT least(end_at, start_at + INTERVAL '${METRICS_MAX_STAY_DAYS * 24} hours');
    $$;

    DO $$
    BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'metrics_link_opens'::regclass
          AND attname = 'creator_ref' AND NOT attisdropped) THEN
        ALTER TABLE metrics_link_opens ADD COLUMN creator_namespace text, ADD COLUMN creator_ref text;
        -- Preserve the attribution available for opens written before deployment.
        UPDATE metrics_link_opens AS opened SET creator_namespace = creator.namespace, creator_ref = creator.person_id
        FROM metrics_room_creators AS creator
        WHERE opened.room_id = creator.room_id AND creator.person_id IS NOT NULL
          AND creator.at <= opened.at AND creator.at >= opened.at - INTERVAL '2160 hours';
      END IF;
    END;
    $$;
    CREATE INDEX IF NOT EXISTS metrics_link_opens_creator
      ON metrics_link_opens (creator_namespace, creator_ref) WHERE creator_ref IS NOT NULL;
    CREATE INDEX IF NOT EXISTS metrics_link_opens_room_time
      ON metrics_link_opens (room_id, at) WHERE starts_window;

    CREATE OR REPLACE FUNCTION metrics_snapshot_link_creator() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      SELECT namespace, person_id INTO NEW.creator_namespace, NEW.creator_ref
      FROM metrics_room_creators WHERE room_id = NEW.room_id
        AND at <= NEW.at AND at >= NEW.at - INTERVAL '2160 hours' FOR KEY SHARE;
      RETURN NEW;
    END;
    $$;

    DROP TRIGGER IF EXISTS metrics_snapshot_link_creator ON metrics_link_opens;
    CREATE TRIGGER metrics_snapshot_link_creator BEFORE INSERT ON metrics_link_opens
      FOR EACH ROW EXECUTE FUNCTION metrics_snapshot_link_creator();

    CREATE OR REPLACE FUNCTION metrics_erase_account_link_creator() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF TG_OP = 'DELETE' OR (to_jsonb(OLD)->>'deleted_at' IS NULL AND to_jsonb(NEW)->>'deleted_at' IS NOT NULL) THEN
        UPDATE metrics_link_opens SET creator_namespace = NULL, creator_ref = NULL
        WHERE creator_namespace = 'account' AND creator_ref = OLD.id::text;
      END IF;
      IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
      RETURN NEW;
    END;
    $$;

    DROP TRIGGER IF EXISTS metrics_erase_account_link_creator ON users;
    CREATE TRIGGER metrics_erase_account_link_creator BEFORE UPDATE OR DELETE ON users
      FOR EACH ROW EXECUTE FUNCTION metrics_erase_account_link_creator();

    ALTER TABLE voice_sessions ADD COLUMN IF NOT EXISTS metrics_conversion_late boolean NOT NULL DEFAULT false;
    CREATE INDEX IF NOT EXISTS voice_sessions_metrics_conversion_late
      ON voice_sessions (id) WHERE metrics_conversion_late;

    CREATE OR REPLACE FUNCTION metrics_queue_conversion_stay() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      -- Deep rollbacks remove the original guest column before this guard.
      NEW.metrics_conversion_late := NEW.metrics_admitted_at IS NOT NULL AND NEW.room_id IS NOT NULL
        AND coalesce(NEW.user_id, to_jsonb(NEW)->>'guest_id') IS NOT NULL;
      RETURN NEW;
    END;
    $$;

    DROP TRIGGER IF EXISTS metrics_queue_conversion_stay ON voice_sessions;
    CREATE TRIGGER metrics_queue_conversion_stay BEFORE INSERT ON voice_sessions
      FOR EACH ROW EXECUTE FUNCTION metrics_queue_conversion_stay();

    -- The exact-cutoff trigger remains the authority for scrub ranges.
    -- Pending rows still need their late coverage and milestones accounted for.
    CREATE OR REPLACE FUNCTION metrics_guard_completed_voice_scrub() RETURNS trigger LANGUAGE plpgsql AS $$
    DECLARE
      old_row jsonb := to_jsonb(OLD);
      new_row jsonb := to_jsonb(NEW);
    BEGIN
      IF (OLD.metrics_late OR OLD.metrics_conversion_late) AND EXISTS (
        SELECT 1 FROM unnest(ARRAY['room_id','guest_id','user_id','client','os','browser','desktop_version']) AS field
        WHERE old_row->>field IS NOT NULL AND new_row->>field IS NULL
      ) THEN
        RAISE EXCEPTION 'Voice history has not been materialized before scrubbing this stay' USING ERRCODE = 'check_violation';
      END IF;
      RETURN NEW;
    END;
    $$;

    CREATE OR REPLACE FUNCTION metrics_guard_activity_scrub() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF EXISTS (SELECT 1 FROM users WHERE id = OLD.user_id AND to_jsonb(users)->>'deleted_at' IS NULL) THEN
        IF OLD.metrics_late OR NOT EXISTS (SELECT 1 FROM metrics_history_guard
            WHERE singleton AND NOT activity_dirty AND OLD.day < activity_before)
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
        AND stay.joined_at < voice_before AND stay.joined_at < quality_before)
      THEN
        RAISE EXCEPTION 'Voice quality history has not been materialized before scrubbing' USING ERRCODE = 'check_violation';
      END IF;
      joined := CASE WHEN stay.metrics_admission_tracked
        THEN stay.metrics_admitted_at ELSE coalesce(stay.metrics_admitted_at, stay.joined_at) END;
      ended := metrics_clipped_stay_end(joined, coalesce(stay.metrics_left_at, stay.left_at));
      IF TG_TABLE_NAME = 'voice_session_samples' THEN
        IF OLD.at >= joined AND OLD.at < ended THEN
          PERFORM metrics_require_quality_days((OLD.at AT TIME ZONE 'Europe/Moscow')::date,
            (OLD.at AT TIME ZONE 'Europe/Moscow')::date);
        END IF;
      ELSIF joined IS NOT NULL THEN
        PERFORM metrics_require_quality_days((joined AT TIME ZONE 'Europe/Moscow')::date,
          (greatest(joined, ended - INTERVAL '1 microsecond') AT TIME ZONE 'Europe/Moscow')::date);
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
      ended timestamptz := metrics_clipped_stay_end(joined, coalesce(OLD.metrics_left_at, OLD.left_at));
    BEGIN
      IF EXISTS (SELECT 1 FROM unnest(ARRAY['room_id','client']) AS field
        WHERE old_row->>field IS NOT NULL AND new_row->>field IS NULL)
      THEN
        IF NOT EXISTS (SELECT 1 FROM metrics_history_guard WHERE singleton AND OLD.joined_at < quality_before) THEN
          RAISE EXCEPTION 'Voice quality history has not been materialized before scrubbing' USING ERRCODE = 'check_violation';
        END IF;
        IF joined IS NOT NULL THEN
          PERFORM metrics_require_quality_days((joined AT TIME ZONE 'Europe/Moscow')::date,
            (greatest(joined, ended - INTERVAL '1 microsecond') AT TIME ZONE 'Europe/Moscow')::date);
        END IF;
      END IF;
      RETURN NEW;
    END;
    $$;

    CREATE OR REPLACE FUNCTION metrics_mark_late_quality_stay() RETURNS trigger LANGUAGE plpgsql AS $$
    DECLARE
      joined timestamptz := CASE WHEN NEW.metrics_admission_tracked
        THEN NEW.metrics_admitted_at ELSE coalesce(NEW.metrics_admitted_at, NEW.joined_at) END;
      ended timestamptz := metrics_clipped_stay_end(joined, coalesce(NEW.metrics_left_at, NEW.left_at));
    BEGIN
      IF NEW.metrics_quality_late OR joined IS NULL THEN RETURN NEW; END IF;
      UPDATE metrics_voice_quality_days SET coverage = coverage || jsonb_build_object(
        'partial', true, 'late_records', coalesce((coverage->>'late_records')::integer, 0) + 1,
        'sources', coalesce(coverage->'sources', '{}'::jsonb) || '{"voice":"partial"}'::jsonb
      ) WHERE definition_version = 1 AND day BETWEEN (joined AT TIME ZONE 'Europe/Moscow')::date
        AND (greatest(joined, ended - INTERVAL '1 microsecond') AT TIME ZONE 'Europe/Moscow')::date;
      RETURN NEW;
    END;
    $$;

    DROP FUNCTION IF EXISTS metrics_voice_scrub_completed(jsonb, timestamptz);
  `);
}

export function down(): void {
  // Keep the clipped guards, attribution and pending coverage for older writers.
}
