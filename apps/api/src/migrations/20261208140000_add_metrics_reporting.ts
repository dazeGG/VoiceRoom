import type { MigrationBuilder } from 'node-pg-migrate';

export function up(pgm: MigrationBuilder): void {
  pgm.sql(`
    SET LOCAL lock_timeout = '5s';

    ALTER TABLE room_rings
      ADD COLUMN IF NOT EXISTS first_accepted_at timestamptz,
      ADD COLUMN IF NOT EXISTS first_accepted_side text;
    ALTER TABLE room_rings DROP CONSTRAINT IF EXISTS room_rings_first_acceptance_check;
    ALTER TABLE room_rings ADD CONSTRAINT room_rings_first_acceptance_check CHECK (
      (first_accepted_at IS NULL AND first_accepted_side IS NULL)
      OR (purpose = 'voice-call' AND first_accepted_at >= started_at
          AND first_accepted_at IS NOT NULL AND started_at IS NOT NULL
          AND first_accepted_side IS NOT NULL AND first_accepted_side IN ('caller', 'recipient'))
    );

    ALTER TABLE metrics_strong_links
      ADD COLUMN IF NOT EXISTS funnel_credit_frozen boolean NOT NULL DEFAULT false,
      ADD COLUMN IF NOT EXISTS room_credit_frozen boolean NOT NULL DEFAULT false;

    CREATE INDEX IF NOT EXISTS direct_messages_call_acceptance_idx ON direct_messages
      ((CASE WHEN jsonb_typeof(metadata#>'{callAcceptance,at}') = 'number'
        THEN (metadata#>>'{callAcceptance,at}')::double precision END));

    CREATE TABLE IF NOT EXISTS metrics_guest_messages (
      message_id text PRIMARY KEY,
      guest_id uuid NOT NULL,
      at timestamptz NOT NULL
    );
    CREATE INDEX IF NOT EXISTS metrics_guest_messages_at_idx ON metrics_guest_messages (at);
    CREATE INDEX IF NOT EXISTS metrics_guest_messages_guest_idx ON metrics_guest_messages (guest_id, at);

    CREATE OR REPLACE FUNCTION metrics_guard_guest_message_scrub() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF current_setting('voiceroom.metrics_guest_message_scrub', true) = 'on'
        AND NOT EXISTS (SELECT 1 FROM metrics_history_guard
          WHERE singleton AND (
            (NOT voice_dirty AND OLD.at < voice_before)
            OR (NOT activity_dirty AND (OLD.at AT TIME ZONE 'Europe/Moscow')::date < activity_before)
          ))
      THEN
        RAISE EXCEPTION 'Guest message history has not been materialized before scrubbing' USING ERRCODE = 'check_violation';
      END IF;
      RETURN OLD;
    END;
    $$;
    DROP TRIGGER IF EXISTS metrics_guard_guest_message_scrub ON metrics_guest_messages;
    CREATE TRIGGER metrics_guard_guest_message_scrub BEFORE DELETE ON metrics_guest_messages
      FOR EACH ROW EXECUTE FUNCTION metrics_guard_guest_message_scrub();

    ALTER TABLE admin_actions
      ALTER COLUMN target_user_id DROP NOT NULL,
      ADD COLUMN IF NOT EXISTS target_person_ref text;
    ALTER TABLE admin_actions DROP CONSTRAINT IF EXISTS admin_actions_action_check;
    ALTER TABLE admin_actions ADD CONSTRAINT admin_actions_action_check CHECK (
      (action = 'person_detail_read' AND target_user_id IS NULL AND
        target_person_ref IS NOT NULL AND target_person_ref ~ '^person-[a-f0-9]{64}$')
      OR (action IN ('block', 'unblock', 'logout', 'delete', 'cancel_deletion', 'badge',
                     'staff_role', 'support_reply', 'support_note', 'support_resolve')
          AND target_user_id IS NOT NULL AND target_person_ref IS NULL)
    );
  `);
}

export function down(): void {
  // Keep acceptance facts, conversion attribution and the audit log on rollback.
}
