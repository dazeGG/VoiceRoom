import type { MigrationBuilder } from 'node-pg-migrate';

export function up(pgm: MigrationBuilder): void {
  pgm.sql("SET LOCAL lock_timeout = '5s'");
  // All existing companions were admitted to revision zero on the primary node.
  pgm.addColumns('native_voice_leases', {
    media_region: { type: 'text', notNull: true, default: 'spb' },
    media_revision: { type: 'integer', notNull: true, default: 0 }
  });
  pgm.addConstraint('native_voice_leases', 'native_voice_leases_media_check', {
    check: "media_region IN ('spb', 'moscow') AND media_revision >= 0"
  });
  pgm.dropConstraint('native_voice_leases', 'native_voice_leases_room_peer_key');
  pgm.addConstraint('native_voice_leases', 'native_voice_leases_room_peer_revision_key', {
    unique: ['room_id', 'peer_id', 'media_revision']
  });
}

export function down(pgm: MigrationBuilder): void {
  pgm.sql("SET LOCAL lock_timeout = '5s'");
  // The previous gate only accepts primary revision-zero companions.
  pgm.sql(`
    UPDATE livekit_gate_credentials AS credential SET revoked_at = now()
    FROM native_voice_leases AS lease
    WHERE credential.id = lease.id::text AND credential.revoked_at IS NULL
      AND (lease.media_region <> 'spb' OR lease.media_revision <> 0);
    DELETE FROM native_voice_leases WHERE media_region <> 'spb' OR media_revision <> 0;
  `);
  pgm.dropConstraint('native_voice_leases', 'native_voice_leases_room_peer_revision_key');
  pgm.addConstraint('native_voice_leases', 'native_voice_leases_room_peer_key', { unique: ['room_id', 'peer_id'] });
  pgm.dropConstraint('native_voice_leases', 'native_voice_leases_media_check');
  pgm.dropColumns('native_voice_leases', ['media_region', 'media_revision']);
}
