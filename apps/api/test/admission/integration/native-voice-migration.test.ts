import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { nativeVoiceIdentity } from '@voiceroom/shared/validation';
import type { GateClaims } from '../../../src/domains/admission/gate-credential-signer.ts';
import { createNativeVoiceRepository } from '../../../src/domains/admission/native-voice.repository.ts';
import { expectedMigrationCatalog, runMigrations } from '../../../src/lib/migrate.ts';
import { kyselyOn } from '../../../src/platform/db/kysely.ts';
import { createTestDatabase } from '../../db-harness.ts';
import { rollBackThrough } from '../../migration-steps.ts';

const MIGRATION = '20261124120000_create_native_voice_leases';
const PRIVATE_MEDIA_MIGRATION = '20261203150000_private_call_media';
const RAW_VIDEO_MIGRATION = '20261203160000_native_owner_raw_video';
const SILENT = { log() {}, info() {}, warn() {}, error() {} };

test('raw owner video mapping can be rolled back after publishers have retired', async (t) => {
  const { databaseUrl, pool, cleanup } = await createTestDatabase(t);
  t.after(cleanup);
  const columns = () =>
    pool.query(
      "SELECT column_default FROM information_schema.columns WHERE table_name='native_voice_owner_transfers' AND column_name='raw_video_sources'"
    );
  assert.equal((await columns()).rowCount, 1);
  const active = randomUUID();
  await pool.query(
    `INSERT INTO native_voice_owner_transfers
      (id, room_id, media_revision, media_region, peer_id, account_id, generation, operation_id,
       target, phase, issued_at, bootstrap_expires_at, principal_epoch, raw_video_sources)
     VALUES ($1, 'raw-test', 0, 'spb', 'peer', 'account', repeat('a',32), $2, 'native', 'active',
             now(), now()+interval '1 minute', 0, ARRAY['camera'])`,
    [active, randomUUID()]
  );
  await assert.rejects(
    rollBackThrough(databaseUrl, RAW_VIDEO_MIGRATION),
    /Retire native video owners before downgrading/
  );
  assert.equal((await columns()).rowCount, 1);
  await pool.query("UPDATE native_voice_owner_transfers SET phase='retired' WHERE id=$1", [active]);
  await runMigrations({ databaseUrl, noLock: false, clearDirty: true, logger: SILENT });
  await rollBackThrough(databaseUrl, RAW_VIDEO_MIGRATION);
  assert.equal((await columns()).rowCount, 0);
  assert.ok((await runMigrations({ databaseUrl, logger: SILENT })).some((row) => row.name === RAW_VIDEO_MIGRATION));
  assert.equal((await columns()).rowCount, 1);
});

test('private call media migration is reversible and does not change ordinary credentials', async (t) => {
  const { databaseUrl, pool, cleanup } = await createTestDatabase(t);
  t.after(cleanup);
  await pool.query("INSERT INTO rooms(id) VALUES ('private-media-migration')");
  await pool.query(`
    INSERT INTO livekit_gate_credentials(id,room_id,peer_id,principal_type,principal_id,principal_epoch,credential_hash,expires_at)
    VALUES ('ordinary-media-credential','private-media-migration','ordinary-peer','account','account',0,repeat('b',64),now()+interval '1 hour')
  `);
  assert.equal((await pool.query('SELECT id FROM private_call_media_leases')).rowCount, 0);
  await rollBackThrough(databaseUrl, PRIVATE_MEDIA_MIGRATION);
  await assert.rejects(pool.query('SELECT id FROM private_call_media_leases'), { code: '42P01' });
  assert.equal(
    (await pool.query("SELECT id FROM livekit_gate_credentials WHERE id='ordinary-media-credential'")).rowCount,
    1
  );
  const applied = await runMigrations({ databaseUrl, logger: SILENT });
  assert.ok(applied.some((migration) => migration.name === PRIVATE_MEDIA_MIGRATION));
  assert.equal((await pool.query('SELECT id FROM private_call_media_leases')).rowCount, 0);
});

test('the native lease migration rolls down and back up without touching existing gate credentials', async (t) => {
  const { databaseUrl, pool, cleanup } = await createTestDatabase(t);
  t.after(cleanup);
  const roomId = 'native-migration';
  const peerId = 'native-peer';
  await pool.query('INSERT INTO rooms(id) VALUES ($1)', [roomId]);
  await pool.query(
    `
    INSERT INTO livekit_gate_credentials(id, room_id, peer_id, principal_type, principal_id, principal_epoch, credential_hash, expires_at)
    VALUES ('ordinary-credential', $1, $2, 'account', 'account', 0, repeat('a', 64), now() + interval '1 hour')
  `,
    [roomId, peerId]
  );
  const leases = createNativeVoiceRepository(kyselyOn(pool));
  const lease = {
    id: randomUUID(),
    room_id: roomId,
    peer_id: peerId,
    generation: 'a'.repeat(32),
    account_id: 'account',
    expires_at: new Date(Date.now() + 60_000)
  };
  assert.ok(await leases.reserve(lease, 2, 2));
  assert.equal(await leases.reserve({ ...lease, id: randomUUID() }, 2, 2), null);
  assert.equal((await leases.list()).length, 1);
  const rolledBack = await rollBackThrough(databaseUrl, MIGRATION);
  await assert.rejects(leases.list(), { code: '42P01' });
  assert.equal(
    (await pool.query("SELECT id FROM livekit_gate_credentials WHERE id = 'ordinary-credential'")).rowCount,
    1
  );
  const applied = await runMigrations({ databaseUrl, logger: SILENT });
  assert.deepEqual(
    applied.map((migration) => migration.name),
    expectedMigrationCatalog().slice(-rolledBack)
  );
  assert.deepEqual(await leases.list(), []);
  assert.ok(await leases.reserve(lease, 1, 2));
});

test('native voice refuses missing admission state and cannot revive a retired lease', async (t) => {
  const { pool, cleanup } = await createTestDatabase(t);
  t.after(cleanup);
  const db = kyselyOn(pool);
  const leases = createNativeVoiceRepository(db);
  const lease = {
    id: randomUUID(),
    is_owner: false,
    room_id: 'native-room',
    peer_id: 'native-peer',
    generation: 'a'.repeat(32),
    account_id: 'account',
    expires_at: new Date(Date.now() + 60_000),
    media_region: 'spb',
    media_revision: 0,
    valid_until: null,
    retired_at: null,
    cleanup_exhausted_at: null
  };
  assert.equal(await leases.reserve(lease, 1, 2), null);
  assert.deepEqual(await leases.list(), []);
  const nextExpiry = new Date(Date.now() + 60_000);
  const validUntil = new Date(Date.now() + 30_000);
  assert.equal(await leases.extend(lease.id, validUntil), false);
  assert.equal(await leases.renew(lease.id, nextExpiry, validUntil), null);
  await db.insertInto('rooms').values({ id: lease.room_id }).execute();
  assert.ok(await leases.reserve(lease, 1, 2));
  await leases.activate(lease.id, validUntil);
  assert.equal(await leases.renew(lease.id, nextExpiry, validUntil), null, 'missing credential refuses the renewal');
  assert.deepEqual(await leases.list(), [{ ...lease, valid_until: validUntil }]);
  const claims: GateClaims = {
    cid: lease.id,
    companion: true,
    exp: lease.expires_at.getTime(),
    iat: Date.now(),
    peer: lease.peer_id,
    pEpoch: 0,
    pId: lease.account_id,
    pType: 'account',
    room: lease.room_id
  };
  assert.deepEqual(await leases.window(claims), { deadline: validUntil.getTime(), expiresAt: claims.exp });
  const retiredAt = new Date();
  assert.equal(await leases.retire(lease, retiredAt), true);
  assert.equal(await leases.retire(lease, new Date(retiredAt.getTime() + 1_000)), false);
  assert.equal(await leases.window(claims), null);
  assert.deepEqual(await leases.list(), [{ ...lease, retired_at: retiredAt }]);
});

test('a media switch opens a new companion slot and rollback revokes the later credential', async (t) => {
  const { databaseUrl, pool, cleanup } = await createTestDatabase(t);
  t.after(cleanup);
  const db = kyselyOn(pool);
  const leases = createNativeVoiceRepository(db);
  const roomId = 'native-media-switch';
  await db.insertInto('rooms').values({ id: roomId }).execute();
  const lease = {
    id: randomUUID(),
    room_id: roomId,
    peer_id: 'native-peer',
    generation: 'a'.repeat(32),
    account_id: 'account',
    expires_at: new Date(Date.now() + 60_000)
  };
  const previous = await leases.reserve(lease, 1, 1);
  assert.equal(previous?.media_region, 'spb');
  assert.equal(previous.media_revision, 0);
  const validUntil = new Date(Date.now() + 30_000);
  await leases.activate(lease.id, validUntil);
  const claims: GateClaims = {
    cid: lease.id,
    companion: true,
    exp: lease.expires_at.getTime(),
    iat: Date.now(),
    peer: lease.peer_id,
    pEpoch: 0,
    pId: lease.account_id,
    pType: 'account',
    room: roomId
  };
  assert.ok(await leases.window(claims));
  await db.updateTable('rooms').set({ media_region: 'moscow', media_revision: 1 }).where('id', '=', roomId).execute();
  assert.equal(await leases.window(claims), null);
  const replacement = await leases.reserve({ ...lease, id: randomUUID() }, 2, 1);
  assert.equal(replacement?.media_region, 'moscow');
  assert.equal(replacement.media_revision, 1);
  assert.equal(await leases.reserve({ ...lease, id: randomUUID(), peer_id: 'other-peer' }, 2, 1), null);
  await db
    .insertInto('livekit_gate_credentials')
    .values({
      id: replacement.id,
      room_id: roomId,
      peer_id: nativeVoiceIdentity(lease.peer_id, replacement.id),
      principal_type: 'account',
      principal_id: lease.account_id,
      principal_epoch: 0,
      credential_hash: 'a'.repeat(64),
      expires_at: lease.expires_at
    })
    .execute();
  await rollBackThrough(databaseUrl, '20261130120000_native_voice_media_assignment');
  assert.ok(
    (
      await db
        .selectFrom('livekit_gate_credentials')
        .select('revoked_at')
        .where('id', '=', replacement.id)
        .executeTakeFirst()
    )?.revoked_at
  );
  assert.deepEqual(await db.selectFrom('native_voice_leases').select('id').execute(), [{ id: lease.id }]);
  await runMigrations({ databaseUrl, logger: SILENT });
  assert.equal((await leases.list())[0]?.media_revision, 0);
});
