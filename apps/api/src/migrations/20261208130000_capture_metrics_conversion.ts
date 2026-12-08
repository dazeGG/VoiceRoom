import type { MigrationBuilder } from 'node-pg-migrate';

export function up(pgm: MigrationBuilder): void {
  pgm.sql(`
    SET LOCAL lock_timeout = '5s';

    ALTER TABLE voice_sessions
      ADD COLUMN IF NOT EXISTS metrics_admitted_at timestamptz,
      ADD COLUMN IF NOT EXISTS metrics_admission_tracked boolean NOT NULL DEFAULT false;
    ALTER TABLE metrics_person_milestones ADD COLUMN IF NOT EXISTS account_first_voice_at timestamptz;
    ALTER TABLE metrics_history_guard ADD COLUMN IF NOT EXISTS conversion_before timestamptz;

    CREATE TABLE IF NOT EXISTS metrics_link_opens (
      namespace text NOT NULL CHECK (namespace IN ('account', 'guest')),
      person_id text NOT NULL,
      room_id text NOT NULL,
      at timestamptz NOT NULL,
      PRIMARY KEY (namespace, person_id, room_id, at)
    );
    CREATE INDEX IF NOT EXISTS metrics_link_opens_at ON metrics_link_opens (at);

    CREATE TABLE IF NOT EXISTS metrics_voice_attempts (
      namespace text NOT NULL CHECK (namespace IN ('account', 'guest')),
      person_id text NOT NULL,
      room_id text NOT NULL,
      at timestamptz NOT NULL,
      PRIMARY KEY (namespace, person_id, room_id, at)
    );
    CREATE INDEX IF NOT EXISTS metrics_voice_attempts_at ON metrics_voice_attempts (at);

    CREATE TABLE IF NOT EXISTS metrics_strong_links (
      guest_id uuid PRIMARY KEY,
      account_id text NOT NULL UNIQUE REFERENCES users (id) ON DELETE CASCADE,
      at timestamptz NOT NULL
    );

    CREATE TABLE IF NOT EXISTS metrics_weak_links (
      guest_id uuid NOT NULL,
      account_id text NOT NULL REFERENCES users (id) ON DELETE CASCADE,
      at timestamptz NOT NULL,
      PRIMARY KEY (guest_id, account_id, at)
    );
    CREATE INDEX IF NOT EXISTS metrics_weak_links_at ON metrics_weak_links (at);

    CREATE TABLE IF NOT EXISTS metrics_room_creators (
      room_id text PRIMARY KEY,
      namespace text CHECK (namespace IN ('account', 'guest')),
      person_id text,
      at timestamptz NOT NULL,
      CHECK ((namespace IS NULL) = (person_id IS NULL))
    );
    CREATE INDEX IF NOT EXISTS metrics_room_creators_at ON metrics_room_creators (at);

    CREATE TABLE IF NOT EXISTS metrics_entry_sources (
      namespace text NOT NULL CHECK (namespace IN ('account', 'guest')),
      person_id text NOT NULL,
      at timestamptz NOT NULL,
      source text NOT NULL CHECK (source IN ('invite', 'public_site_cta', 'desktop', 'direct', 'campaign', 'unknown')),
      PRIMARY KEY (namespace, person_id, at)
    );
    CREATE INDEX IF NOT EXISTS metrics_entry_sources_at ON metrics_entry_sources (at);

    CREATE TABLE IF NOT EXISTS metrics_registration_sources (
      account_id text PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
      at timestamptz NOT NULL,
      source text NOT NULL CHECK (source IN ('invite', 'public_site_cta', 'desktop', 'direct', 'campaign', 'unknown'))
    );
    CREATE INDEX IF NOT EXISTS metrics_registration_sources_at ON metrics_registration_sources (at);

    CREATE TABLE IF NOT EXISTS metrics_conversion_coverage (
      week date PRIMARY KEY,
      first_at timestamptz NOT NULL,
      sightings integer NOT NULL DEFAULT 0,
      identified_sightings integer NOT NULL DEFAULT 0,
      link_opens integer NOT NULL DEFAULT 0,
      identified_link_opens integer NOT NULL DEFAULT 0,
      attempts integer NOT NULL DEFAULT 0,
      identified_attempts integer NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS metrics_conversion_weeks (
      week date NOT NULL,
      definition_version integer NOT NULL,
      timezone text NOT NULL,
      as_of timestamptz NOT NULL,
      mature_at timestamptz NOT NULL,
      frozen_at timestamptz,
      coverage jsonb NOT NULL,
      funnel jsonb NOT NULL,
      registration jsonb NOT NULL,
      sources jsonb NOT NULL,
      virality jsonb NOT NULL,
      PRIMARY KEY (week, definition_version)
    );

    CREATE OR REPLACE FUNCTION metrics_erase_account_conversion() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF TG_OP = 'DELETE' OR (to_jsonb(OLD)->>'deleted_at' IS NULL AND to_jsonb(NEW)->>'deleted_at' IS NOT NULL) THEN
        DELETE FROM metrics_link_opens WHERE namespace = 'account' AND person_id = OLD.id::text;
        DELETE FROM metrics_voice_attempts WHERE namespace = 'account' AND person_id = OLD.id::text;
        DELETE FROM metrics_room_creators WHERE namespace = 'account' AND person_id = OLD.id::text;
        DELETE FROM metrics_entry_sources WHERE namespace = 'account' AND person_id = OLD.id::text;
        DELETE FROM metrics_registration_sources WHERE account_id = OLD.id;
        DELETE FROM metrics_weak_links WHERE account_id = OLD.id;
        DELETE FROM metrics_strong_links WHERE account_id = OLD.id;
      END IF;
      RETURN NULL;
    END;
    $$;

    DROP TRIGGER IF EXISTS metrics_erase_account_conversion ON users;
    CREATE TRIGGER metrics_erase_account_conversion AFTER UPDATE OR DELETE ON users
      FOR EACH ROW EXECUTE FUNCTION metrics_erase_account_conversion();

    CREATE OR REPLACE FUNCTION metrics_guard_conversion_scrub() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF current_setting('voiceroom.metrics_conversion_scrub', true) = 'on'
        AND NOT EXISTS (SELECT 1 FROM metrics_history_guard WHERE singleton AND OLD.at < conversion_before)
      THEN
        RAISE EXCEPTION 'Conversion history has not been materialized before scrubbing' USING ERRCODE = 'check_violation';
      END IF;
      RETURN OLD;
    END;
    $$;

    CREATE OR REPLACE FUNCTION metrics_guard_conversion_voice() RETURNS trigger LANGUAGE plpgsql AS $$
    DECLARE
      old_row jsonb := to_jsonb(OLD);
      new_row jsonb := to_jsonb(NEW);
    BEGIN
      -- Older schema rollbacks can remove some of the identifying columns.
      IF OLD.metrics_admitted_at IS NOT NULL
        AND EXISTS (SELECT 1 FROM unnest(ARRAY['room_id', 'guest_id', 'user_id']) AS field
          WHERE old_row->>field IS NOT NULL AND new_row->>field IS NULL)
        AND NOT EXISTS (SELECT 1 FROM metrics_history_guard WHERE singleton AND OLD.joined_at < conversion_before)
      THEN
        RAISE EXCEPTION 'Conversion history has not been materialized before voice scrubbing' USING ERRCODE = 'check_violation';
      END IF;
      RETURN NEW;
    END;
    $$;
    DROP TRIGGER IF EXISTS metrics_guard_conversion_voice ON voice_sessions;
    CREATE TRIGGER metrics_guard_conversion_voice BEFORE UPDATE ON voice_sessions
      FOR EACH ROW EXECUTE FUNCTION metrics_guard_conversion_voice();

    DO $$
    DECLARE
      detail text;
    BEGIN
      FOREACH detail IN ARRAY ARRAY['metrics_link_opens', 'metrics_voice_attempts', 'metrics_weak_links',
        'metrics_room_creators', 'metrics_entry_sources', 'metrics_registration_sources']
      LOOP
        EXECUTE format('DROP TRIGGER IF EXISTS metrics_guard_conversion_scrub ON %I', detail);
        EXECUTE format('CREATE TRIGGER metrics_guard_conversion_scrub BEFORE DELETE ON %I
          FOR EACH ROW EXECUTE FUNCTION metrics_guard_conversion_scrub()', detail);
      END LOOP;
    END;
    $$;
  `);
}

export function down(): void {
  // The old process can still scrub materialized ranges. Keep all capture,
  // frozen data and guard/erasure triggers across application rollback.
}
