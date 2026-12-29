import type { MigrationBuilder } from 'node-pg-migrate';

const CONSTRAINT = `
  ALTER TABLE admin_actions DROP CONSTRAINT admin_actions_action_check;
  ALTER TABLE admin_actions ADD CONSTRAINT admin_actions_action_check CHECK (
    (action = 'person_detail_read' AND target_user_id IS NULL AND
      target_person_ref IS NOT NULL AND target_person_ref ~ '^person-[a-f0-9]{64}$')
    OR (action IN ('block', 'unblock', 'logout', 'delete', 'cancel_deletion', 'badge',
                   'staff_role', 'support_reply', 'support_note', 'support_resolve'EXTRA)
        AND target_user_id IS NOT NULL AND target_person_ref IS NULL)
  );
`;

export function up(pgm: MigrationBuilder): void {
  pgm.sql(`
    CREATE TABLE r_testers (
      user_id varchar(36) PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      accepted_at timestamptz NOT NULL DEFAULT now(),
      accepted_by varchar(36) REFERENCES users(id) ON DELETE SET NULL
    );
    INSERT INTO r_testers (user_id)
      SELECT v.user_id FROM voice_sessions v JOIN users u ON u.id = v.user_id WHERE v.client = 'desktop_rust'
      UNION
      SELECT user_id FROM sessions WHERE user_agent ILIKE '%VoiceRoomRust/%';
    UPDATE users SET metadata = metadata || '{"rClientUsed":true}'::jsonb
      FROM r_testers WHERE users.id = r_testers.user_id;
  `);
  pgm.sql(CONSTRAINT.replace('EXTRA', ", 'r_tester_accept', 'r_tester_remove'"));
}

export function down(pgm: MigrationBuilder): void {
  pgm.sql(`
    DROP TABLE r_testers;
    UPDATE users SET metadata = metadata - 'rClientUsed' WHERE metadata ? 'rClientUsed';
    DELETE FROM admin_actions WHERE action IN ('r_tester_accept', 'r_tester_remove');
  `);
  pgm.sql(CONSTRAINT.replace('EXTRA', ''));
}
