import type { MigrationBuilder } from 'node-pg-migrate';

export function up(pgm: MigrationBuilder): void {
  pgm.sql("SET LOCAL lock_timeout = '5s'");
  pgm.addColumns('system_snapshots', {
    sfu2_sampled: { type: 'boolean' },
    sfu2_bytes_in: { type: 'bigint' },
    sfu2_bytes_out: { type: 'bigint' },
    sfu2_packets_in: { type: 'bigint' },
    sfu2_lost_in: { type: 'bigint' },
    sfu2_packets_out: { type: 'bigint' },
    sfu2_lost_out: { type: 'bigint' },
    sfu2_retransmit_out: { type: 'bigint' },
    sfu2_cpu_pct: { type: 'double precision' },
    sfu2_rss_bytes: { type: 'bigint' }
  });
  pgm.addColumns('voice_sessions', {
    media_region: { type: 'text' },
    media_switched: { type: 'boolean' }
  });
  pgm.addConstraint('voice_sessions', 'voice_sessions_media_region_check', {
    check: "media_region IN ('spb', 'moscow')"
  });
}

export function down(pgm: MigrationBuilder): void {
  pgm.sql("SET LOCAL lock_timeout = '5s'");
  pgm.dropConstraint('voice_sessions', 'voice_sessions_media_region_check');
  pgm.dropColumns('voice_sessions', ['media_region', 'media_switched']);
  pgm.dropColumns('system_snapshots', [
    'sfu2_sampled',
    'sfu2_bytes_in',
    'sfu2_bytes_out',
    'sfu2_packets_in',
    'sfu2_lost_in',
    'sfu2_packets_out',
    'sfu2_lost_out',
    'sfu2_retransmit_out',
    'sfu2_cpu_pct',
    'sfu2_rss_bytes'
  ]);
}
