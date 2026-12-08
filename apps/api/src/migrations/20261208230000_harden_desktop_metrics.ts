import type { MigrationBuilder } from 'node-pg-migrate';

export function up(pgm: MigrationBuilder): void {
  pgm.sql(`
    SET LOCAL lock_timeout = '5s';

    ALTER TABLE sessions ADD COLUMN IF NOT EXISTS desktop_activation_claimed boolean NOT NULL DEFAULT false;

    CREATE TABLE IF NOT EXISTS metrics_desktop_intake_days (
      day date NOT NULL,
      address_key text NOT NULL,
      installations integer NOT NULL,
      PRIMARY KEY (day, address_key)
    );

    ALTER TABLE metrics_desktop_facts ADD COLUMN IF NOT EXISTS received_at timestamptz;
    UPDATE metrics_desktop_facts SET received_at = at WHERE received_at IS NULL;
    ALTER TABLE metrics_desktop_facts ALTER COLUMN received_at SET NOT NULL;
    CREATE INDEX IF NOT EXISTS metrics_desktop_facts_received ON metrics_desktop_facts (received_at);
    CREATE INDEX IF NOT EXISTS metrics_desktop_facts_use_received
      ON metrics_desktop_facts (installation_id, received_at)
      WHERE kind = 'daily_use' AND (shell_visible OR in_call OR trusted_usage);

    ALTER TABLE metrics_desktop_installations ADD COLUMN IF NOT EXISTS first_launch_received_at timestamptz;
    UPDATE metrics_desktop_installations SET first_launch_received_at = first_launch_at
      WHERE first_launch_received_at IS NULL AND first_launch_at IS NOT NULL;
    CREATE INDEX IF NOT EXISTS metrics_desktop_installations_first_received
      ON metrics_desktop_installations (first_launch_received_at);

    ALTER TABLE metrics_desktop_days ADD COLUMN IF NOT EXISTS mature integer;
    UPDATE metrics_desktop_days SET mature = first_launches WHERE mature IS NULL;
    ALTER TABLE metrics_desktop_days ALTER COLUMN mature SET DEFAULT 0, ALTER COLUMN mature SET NOT NULL,
      ALTER COLUMN frozen_at DROP NOT NULL;

    ALTER TABLE metrics_desktop_guard ADD COLUMN IF NOT EXISTS capture_started_at timestamptz;
    UPDATE metrics_desktop_guard SET capture_started_at = LEAST(
      (SELECT min(received_at) FROM metrics_desktop_facts),
      (SELECT min(first_launch_received_at) FROM metrics_desktop_installations),
      (SELECT min(day::timestamp AT TIME ZONE 'Europe/Moscow') FROM metrics_desktop_days)
    ) WHERE capture_started_at IS NULL;

    CREATE OR REPLACE FUNCTION metrics_guard_desktop_erase() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF current_setting('voiceroom.metrics_erasure', true) IS DISTINCT FROM 'on' THEN
        IF TG_TABLE_NAME = 'metrics_desktop_installations' OR NOT EXISTS (
          SELECT 1 FROM metrics_desktop_guard AS guard JOIN metrics_desktop_days AS snapshot
            ON snapshot.day = (to_jsonb(OLD)->>'day')::date
          WHERE guard.singleton AND (to_jsonb(OLD)->>'received_at')::timestamptz < guard.detail_before
            AND (to_jsonb(OLD)->>'at')::timestamptz < guard.detail_before
        ) THEN
          RAISE EXCEPTION 'Desktop history has not been materialized before scrubbing' USING ERRCODE = 'check_violation';
        END IF;
      END IF;
      RETURN OLD;
    END;
    $$;
  `);
}

export function down(): void {
  // Keep the new history fields, intake limits, session claims and deletion guard on rollback.
}
