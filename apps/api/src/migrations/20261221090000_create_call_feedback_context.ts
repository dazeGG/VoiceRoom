import type { MigrationBuilder } from 'node-pg-migrate';

export async function up(pgm: MigrationBuilder): Promise<void> {
  pgm.sql("SET LOCAL lock_timeout = '5s'");
  pgm.createTable('call_feedback_context', {
    feedback_id: { type: 'uuid', primaryKey: true, references: 'call_feedback(id)', onDelete: 'CASCADE' },
    stay_id: { type: 'uuid', unique: true, notNull: true, references: 'voice_sessions(id)', onDelete: 'CASCADE' },
    expires_at: { type: 'timestamptz', notNull: true },
    context: { type: 'jsonb', notNull: true }
  });
  pgm.createIndex('call_feedback_context', 'expires_at');
}

export async function down(pgm: MigrationBuilder): Promise<void> {
  pgm.sql("SET LOCAL lock_timeout = '5s'");
  pgm.dropTable('call_feedback_context');
}
