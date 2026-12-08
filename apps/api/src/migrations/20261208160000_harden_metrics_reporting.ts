import type { MigrationBuilder } from 'node-pg-migrate';

export function up(pgm: MigrationBuilder): void {
  pgm.sql(`
    SET LOCAL lock_timeout = '5s';

    ALTER TABLE metrics_link_opens
      ADD COLUMN IF NOT EXISTS starts_window boolean NOT NULL DEFAULT true,
      ADD COLUMN IF NOT EXISTS attempt_from timestamptz;

    -- Preserve the previous report's classification of surviving opens.
    -- Only a window starter advances the 30-day clock.
    WITH RECURSIVE linked AS (
      SELECT o.*, CASE WHEN l.account_id IS NOT NULL OR o.namespace = 'account'
        THEN 'account:' || coalesce(l.account_id, o.person_id) ELSE 'guest:' || o.person_id END AS person
      FROM metrics_link_opens o
      LEFT JOIN metrics_strong_links l ON o.namespace = 'guest' AND l.guest_id::text = o.person_id
    ), ordered AS (
      SELECT *, row_number() OVER (PARTITION BY room_id, person ORDER BY at, namespace DESC) AS position
      FROM linked
    ), classified AS (
      SELECT *, CASE WHEN starts_window THEN at END AS window_start,
        coalesce(attempt_from, at - interval '2 minutes') AS attempt_floor, starts_window AS entry
      FROM ordered WHERE position = 1
      UNION ALL
      SELECT o.*, CASE WHEN next.entry THEN o.at ELSE c.window_start END,
        coalesce(o.attempt_from, greatest(o.at - interval '2 minutes', c.window_start + interval '720 hours')),
        next.entry
      FROM classified c JOIN ordered o USING (room_id, person)
      CROSS JOIN LATERAL (
        SELECT o.starts_window AND (
          o.attempt_from IS NOT NULL OR c.window_start IS NULL OR o.at >= c.window_start + interval '720 hours'
        ) AS entry
      ) next
      WHERE o.position = c.position + 1
    )
    UPDATE metrics_link_opens o
    SET starts_window = c.entry, attempt_from = c.attempt_floor
    FROM classified c
    WHERE (o.namespace, o.person_id, o.room_id, o.at) = (c.namespace, c.person_id, c.room_id, c.at)
      AND o.attempt_from IS NULL AND o.starts_window;

    -- Account deletion already erases these rows explicitly in the users
    -- trigger. Keep referential integrity without a second, cascading writer.
    ALTER TABLE metrics_registration_sources DROP CONSTRAINT IF EXISTS metrics_registration_sources_account_id_fkey;
    ALTER TABLE metrics_registration_sources ADD CONSTRAINT metrics_registration_sources_account_id_fkey
      FOREIGN KEY (account_id) REFERENCES users (id);
    ALTER TABLE metrics_strong_links DROP CONSTRAINT IF EXISTS metrics_strong_links_account_id_fkey;
    ALTER TABLE metrics_strong_links ADD CONSTRAINT metrics_strong_links_account_id_fkey
      FOREIGN KEY (account_id) REFERENCES users (id);
    ALTER TABLE metrics_weak_links DROP CONSTRAINT IF EXISTS metrics_weak_links_account_id_fkey;
    ALTER TABLE metrics_weak_links ADD CONSTRAINT metrics_weak_links_account_id_fkey
      FOREIGN KEY (account_id) REFERENCES users (id);

    CREATE OR REPLACE FUNCTION metrics_guard_guest_message_scrub() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF current_setting('voiceroom.metrics_erasure', true) IS DISTINCT FROM 'on'
        AND (current_setting('voiceroom.metrics_guest_message_scrub', true) IS DISTINCT FROM 'on'
          OR NOT EXISTS (SELECT 1 FROM metrics_history_guard
            WHERE singleton AND (
              (NOT voice_dirty AND OLD.at < voice_before)
              OR (NOT activity_dirty AND (OLD.at AT TIME ZONE 'Europe/Moscow')::date < activity_before)
            )))
      THEN
        RAISE EXCEPTION 'Guest message history has not been materialized before scrubbing' USING ERRCODE = 'check_violation';
      END IF;
      RETURN OLD;
    END;
    $$;
  `);
}

export function down(): void {
  // Keep the durable entry classification and required delete guard.
}
