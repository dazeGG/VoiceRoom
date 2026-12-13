import type { MigrationBuilder } from 'node-pg-migrate';

export function up(pgm: MigrationBuilder): void {
  pgm.sql(`
    SET LOCAL lock_timeout = '5s';

    CREATE TABLE IF NOT EXISTS metrics_desktop_guard (
      singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
      observed_from timestamptz NOT NULL DEFAULT clock_timestamp(),
      detail_before timestamptz
    );
    INSERT INTO metrics_desktop_guard DEFAULT VALUES ON CONFLICT (singleton) DO NOTHING;

    CREATE TABLE IF NOT EXISTS metrics_desktop_installations (
      id uuid PRIMARY KEY,
      first_launch_at timestamptz,
      first_activated_at timestamptz,
      last_launch_at timestamptz,
      last_version_at timestamptz,
      last_version text
    );
    CREATE INDEX IF NOT EXISTS metrics_desktop_installations_first_launch
      ON metrics_desktop_installations (first_launch_at);

    CREATE TABLE IF NOT EXISTS metrics_desktop_activations (
      installation_id uuid PRIMARY KEY REFERENCES metrics_desktop_installations (id) ON DELETE CASCADE,
      account_id text NOT NULL REFERENCES users (id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS metrics_desktop_activations_account ON metrics_desktop_activations (account_id);

    CREATE TABLE IF NOT EXISTS metrics_desktop_facts (
      installation_id uuid NOT NULL REFERENCES metrics_desktop_installations (id) ON DELETE CASCADE,
      fact_id uuid NOT NULL,
      at timestamptz NOT NULL,
      day date NOT NULL GENERATED ALWAYS AS ((at AT TIME ZONE 'Europe/Moscow')::date) STORED,
      kind text NOT NULL CHECK (kind IN ('first_launch', 'launch', 'version_update', 'daily_use')),
      version text NOT NULL,
      platform text NOT NULL,
      arch text NOT NULL,
      shell_visible boolean,
      in_call boolean,
      trusted_usage boolean,
      PRIMARY KEY (installation_id, fact_id),
      CHECK ((kind = 'daily_use' AND shell_visible IS NOT NULL AND in_call IS NOT NULL AND trusted_usage IS NOT NULL)
          OR (kind <> 'daily_use' AND shell_visible IS NULL AND in_call IS NULL AND trusted_usage IS NULL))
    );
    CREATE INDEX IF NOT EXISTS metrics_desktop_facts_at ON metrics_desktop_facts (at);
    CREATE INDEX IF NOT EXISTS metrics_desktop_facts_day ON metrics_desktop_facts (day);
    CREATE UNIQUE INDEX IF NOT EXISTS metrics_desktop_facts_daily_use ON metrics_desktop_facts (installation_id, day)
      WHERE kind = 'daily_use';
    CREATE INDEX IF NOT EXISTS metrics_desktop_facts_use ON metrics_desktop_facts (installation_id, at)
      WHERE kind = 'daily_use' AND (shell_visible OR in_call OR trusted_usage);

    CREATE TABLE IF NOT EXISTS metrics_desktop_days (
      day date PRIMARY KEY,
      definition_version integer NOT NULL,
      timezone text NOT NULL,
      frozen_at timestamptz NOT NULL,
      first_launches integer NOT NULL DEFAULT 0,
      launches integer NOT NULL DEFAULT 0,
      version_updates integer NOT NULL DEFAULT 0,
      activated integer NOT NULL DEFAULT 0,
      used integer NOT NULL DEFAULT 0,
      late_records integer NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS metrics_desktop_erasures (
      installation_hash bytea PRIMARY KEY,
      erased_at timestamptz NOT NULL DEFAULT clock_timestamp()
    );

    CREATE OR REPLACE FUNCTION metrics_guard_desktop_erase() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF current_setting('voiceroom.metrics_erasure', true) IS DISTINCT FROM 'on' THEN
        IF TG_TABLE_NAME = 'metrics_desktop_installations' OR NOT EXISTS (
          SELECT 1 FROM metrics_desktop_guard AS guard JOIN metrics_desktop_days AS snapshot
            ON snapshot.day = (to_jsonb(OLD)->>'day')::date
          WHERE guard.singleton AND (to_jsonb(OLD)->>'at')::timestamptz < guard.detail_before
        ) THEN
          RAISE EXCEPTION 'Desktop history has not been materialized before scrubbing' USING ERRCODE = 'check_violation';
        END IF;
      END IF;
      RETURN OLD;
    END;
    $$;

    DROP TRIGGER IF EXISTS metrics_guard_desktop_fact_delete ON metrics_desktop_facts;
    CREATE TRIGGER metrics_guard_desktop_fact_delete BEFORE DELETE ON metrics_desktop_facts
      FOR EACH ROW EXECUTE FUNCTION metrics_guard_desktop_erase();
    DROP TRIGGER IF EXISTS metrics_guard_desktop_installation_delete ON metrics_desktop_installations;
    CREATE TRIGGER metrics_guard_desktop_installation_delete BEFORE DELETE ON metrics_desktop_installations
      FOR EACH ROW EXECUTE FUNCTION metrics_guard_desktop_erase();

    CREATE OR REPLACE FUNCTION metrics_erase_desktop_account() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF to_jsonb(OLD)->>'deleted_at' IS NULL AND to_jsonb(NEW)->>'deleted_at' IS NOT NULL THEN
        DELETE FROM metrics_desktop_activations WHERE account_id = OLD.id;
      END IF;
      RETURN NEW;
    END;
    $$;
    DROP TRIGGER IF EXISTS metrics_erase_desktop_account ON users;
    CREATE TRIGGER metrics_erase_desktop_account BEFORE UPDATE ON users
      FOR EACH ROW EXECUTE FUNCTION metrics_erase_desktop_account();
  `);
}

export function down(): void {
  // Keep the detail, installation milestones, frozen days and their deletion guards.
}
