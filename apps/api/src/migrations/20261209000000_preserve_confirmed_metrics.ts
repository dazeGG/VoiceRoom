import type { MigrationBuilder } from 'node-pg-migrate';
import { FIRST_WEEK, METRICS_DEFINITION, calendarDate } from '../domains/admin/metrics-calendar.policy.ts';

export function up(pgm: MigrationBuilder): void {
  pgm.sql(`
    SET LOCAL lock_timeout = '5s';
    ALTER TABLE voice_sessions ADD COLUMN IF NOT EXISTS metrics_presence_gaps jsonb;
    CREATE INDEX IF NOT EXISTS metrics_guest_sightings_first_seen ON metrics_guest_sightings (first_seen_at);

    -- Takes the stay as jsonb so the function does not depend on the voice_sessions row type
    -- and a rollback can still drop that table.
    CREATE OR REPLACE FUNCTION metrics_presence_bounds(stay jsonb, clipped boolean)
      RETURNS TABLE (start_at timestamptz, end_at timestamptz) LANGUAGE sql STABLE AS $$
      WITH bounds AS (
        SELECT CASE WHEN (stay->>'metrics_admission_tracked')::boolean THEN (stay->>'metrics_admitted_at')::timestamptz
          ELSE coalesce((stay->>'metrics_admitted_at')::timestamptz, (stay->>'joined_at')::timestamptz) END AS first_at,
          coalesce((stay->>'metrics_left_at')::timestamptz, (stay->>'left_at')::timestamptz) AS last_at
      ), envelope AS (
        SELECT first_at, CASE WHEN clipped THEN metrics_clipped_stay_end(first_at, last_at) ELSE last_at END AS last_at
        FROM bounds WHERE first_at IS NOT NULL AND first_at <= last_at
      ), gaps AS (
        SELECT range_agg(tstzrange(to_timestamp((gap->>0)::double precision / 1000),
                                   to_timestamp((gap->>1)::double precision / 1000))) AS absent
        FROM jsonb_array_elements(CASE WHEN jsonb_typeof(stay->'metrics_presence_gaps') = 'array'
          THEN stay->'metrics_presence_gaps' ELSE '[]'::jsonb END) AS gap
      )
      SELECT lower(segment), upper(segment)
      FROM envelope CROSS JOIN gaps
        CROSS JOIN LATERAL unnest(tstzmultirange(tstzrange(first_at, last_at)) - coalesce(absent, '{}'::tstzmultirange)) AS segment
      UNION ALL SELECT first_at, last_at FROM envelope WHERE first_at = last_at;
    $$;

    CREATE OR REPLACE FUNCTION metrics_history_room_kind(snapshot text, room_kind text, is_static boolean, fallback text)
      RETURNS text LANGUAGE sql IMMUTABLE AS $$
      SELECT coalesce(
        CASE WHEN snapshot IN ('static_main', 'temporary_main', 'widget', 'call', 'meet') THEN snapshot END,
        CASE WHEN room_kind IN ('static_main', 'temporary_main', 'widget', 'call', 'meet') THEN room_kind
          WHEN room_kind = 'main' AND is_static THEN 'static_main'
          WHEN room_kind = 'main' AND NOT is_static THEN 'temporary_main' END,
        CASE WHEN fallback IN ('static_main', 'temporary_main', 'widget', 'call', 'meet') THEN fallback END
      );
    $$;

    CREATE OR REPLACE FUNCTION metrics_guard_quality_detail() RETURNS trigger LANGUAGE plpgsql AS $$
    DECLARE
      stay voice_sessions%ROWTYPE;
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
      IF TG_TABLE_NAME = 'voice_session_samples' THEN
        IF EXISTS (SELECT 1 FROM metrics_presence_bounds(to_jsonb(stay), true)
          WHERE start_at < end_at AND OLD.at < end_at AND OLD.at + INTERVAL '1 minute' > start_at)
        THEN
          PERFORM metrics_require_quality_days((OLD.at AT TIME ZONE 'Europe/Moscow')::date,
            (OLD.at AT TIME ZONE 'Europe/Moscow')::date);
        END IF;
      ELSE
        PERFORM metrics_require_quality_days((start_at AT TIME ZONE 'Europe/Moscow')::date,
          (greatest(start_at, end_at - INTERVAL '1 microsecond') AT TIME ZONE 'Europe/Moscow')::date)
        FROM metrics_presence_bounds(to_jsonb(stay), true);
      END IF;
      RETURN OLD;
    END;
    $$;

    CREATE OR REPLACE FUNCTION metrics_guard_quality_stay() RETURNS trigger LANGUAGE plpgsql AS $$
    DECLARE
      old_row jsonb := to_jsonb(OLD);
      new_row jsonb := to_jsonb(NEW);
    BEGIN
      IF EXISTS (SELECT 1 FROM unnest(ARRAY['room_id','client']) AS field
        WHERE old_row->>field IS NOT NULL AND new_row->>field IS NULL)
      THEN
        IF NOT EXISTS (SELECT 1 FROM metrics_history_guard WHERE singleton AND OLD.joined_at < quality_before) THEN
          RAISE EXCEPTION 'Voice quality history has not been materialized before scrubbing' USING ERRCODE = 'check_violation';
        END IF;
        PERFORM metrics_require_quality_days((start_at AT TIME ZONE 'Europe/Moscow')::date,
          (greatest(start_at, end_at - INTERVAL '1 microsecond') AT TIME ZONE 'Europe/Moscow')::date)
        FROM metrics_presence_bounds(to_jsonb(OLD), true);
      END IF;
      RETURN NEW;
    END;
    $$;

    CREATE OR REPLACE FUNCTION metrics_mark_late_quality_stay() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF NEW.metrics_quality_late THEN RETURN NEW; END IF;
      UPDATE metrics_voice_quality_days SET coverage = coverage || jsonb_build_object(
        'partial', true, 'late_records', coalesce((coverage->>'late_records')::integer, 0) + 1,
        'sources', coalesce(coverage->'sources', '{}'::jsonb) || '{"voice":"partial"}'::jsonb
      ) WHERE definition_version = ${METRICS_DEFINITION} AND EXISTS (
        SELECT 1 FROM metrics_presence_bounds(to_jsonb(NEW), true)
        WHERE day BETWEEN (start_at AT TIME ZONE 'Europe/Moscow')::date
          AND (greatest(start_at, end_at - INTERVAL '1 microsecond') AT TIME ZONE 'Europe/Moscow')::date
      );
      RETURN NEW;
    END;
    $$;

    CREATE OR REPLACE FUNCTION metrics_guard_guest_cohort() RETURNS trigger LANGUAGE plpgsql AS $$
    DECLARE
      cohort_week date := date_trunc('week', OLD.first_seen_at AT TIME ZONE 'Europe/Moscow')::date;
    BEGIN
      IF current_setting('voiceroom.metrics_erasure', true) IS DISTINCT FROM 'on'
        AND cohort_week >= DATE '${calendarDate(FIRST_WEEK)}'
        AND NOT EXISTS (SELECT 1 FROM metrics_retention_weeks
          WHERE week = cohort_week AND definition_version = ${METRICS_DEFINITION})
      THEN
        RAISE EXCEPTION 'Guest cohort has not been materialized before scrubbing' USING ERRCODE = 'check_violation';
      END IF;
      RETURN OLD;
    END;
    $$;
    DROP TRIGGER IF EXISTS metrics_guard_guest_cohort ON metrics_guest_sightings;
    CREATE TRIGGER metrics_guard_guest_cohort BEFORE DELETE ON metrics_guest_sightings
      FOR EACH ROW EXECUTE FUNCTION metrics_guard_guest_cohort();
  `);
}

export function down(): void {
  // Keep the new presence detail and protections for frozen history on rollback.
}
