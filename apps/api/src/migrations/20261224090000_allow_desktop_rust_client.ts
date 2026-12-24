// A stay in voice may come from VoiceRoom R, the desktop app in Rust, a client
// kind of its own: its load must not be averaged into the Electron app's. A
// rollback counts those stays as the desktop app again, so the older check
// holds over every row.

import type { MigrationBuilder } from 'node-pg-migrate';

export async function up(pgm: MigrationBuilder): Promise<void> {
  pgm.sql("SET LOCAL lock_timeout = '5s'");
  pgm.dropConstraint('voice_sessions', 'voice_sessions_client_check');
  pgm.addConstraint('voice_sessions', 'voice_sessions_client_check', {
    check: "client IS NULL OR client IN ('desktop_app', 'desktop_rust', 'mobile_app', 'mobile', 'browser')"
  });
}

export async function down(pgm: MigrationBuilder): Promise<void> {
  pgm.sql("SET LOCAL lock_timeout = '5s'");
  pgm.dropConstraint('voice_sessions', 'voice_sessions_client_check');
  pgm.sql("UPDATE voice_sessions SET client = 'desktop_app' WHERE client = 'desktop_rust'");
  pgm.addConstraint('voice_sessions', 'voice_sessions_client_check', {
    check: "client IS NULL OR client IN ('desktop_app', 'mobile_app', 'mobile', 'browser')"
  });
}
