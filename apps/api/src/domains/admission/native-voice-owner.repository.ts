import { randomUUID } from 'node:crypto';
import { sql, type Selectable } from 'kysely';
import type { NativeVoiceMediaSource, NativeVoiceOwnerRequest } from '@voiceroom/shared/contracts/admission';
import type { NativeVoiceOwners } from '@voiceroom/shared/contracts/realtime';
import { nativeVoiceMediaIdentity, nativeVoiceOwnerIdentity } from '@voiceroom/shared/validation';
import type { Database } from '../../platform/db/kysely.ts';
import type { NativeVoiceOwnerTransfers } from '../../platform/db/schema.ts';
import { lockPrincipal } from './gate-credential.repository.ts';
import type { GateClaims } from './gate-credential-signer.ts';
import type { RoomMediaAssignment } from './livekit-config.ts';

export type VoiceOwner = Selectable<NativeVoiceOwnerTransfers>;

async function bumpMapping(db: Database, room: string, revision: number) {
  await db
    .updateTable('native_voice_owner_rooms')
    .set({ mapping_revision: sql`nextval('native_voice_owner_revision')` })
    .where('room_id', '=', room)
    .where('media_revision', '=', revision)
    .execute();
}

export async function retireVoiceOwner(db: Database, owner: VoiceOwner) {
  const at = new Date();
  await db
    .updateTable('native_voice_owner_transfers')
    .set({ phase: 'retiring' })
    .where('id', '=', owner.id)
    .where('phase', 'not in', ['retiring', 'retired'])
    .execute();
  await db
    .updateTable('native_voice_leases')
    .set({ valid_until: null, retired_at: at })
    .where('id', '=', owner.id)
    .where('retired_at', 'is', null)
    .execute();
  await db
    .updateTable('livekit_gate_credentials')
    .set({ revoked_at: at })
    .where('id', '=', owner.id)
    .where('revoked_at', 'is', null)
    .execute();
  if (owner.phase === 'active') await bumpMapping(db, owner.room_id, owner.media_revision);
}

export async function voiceReservationCapacity(
  trx: Database,
  roomId: string,
  revision: number,
  peerId: string,
  accountId: string
) {
  // No token exists before prepare commits. A crashed process cannot
  // retain a capacity reservation forever. Keep the chain for CAS retries.
  await sql`UPDATE native_voice_owner_transfers o SET phase='retired'
        WHERE (o.room_id=${roomId} OR o.account_id=${accountId}) AND o.phase='preparing'
          AND o.bootstrap_expires_at<=clock_timestamp()
          AND NOT EXISTS (SELECT 1 FROM native_voice_leases l WHERE l.id=o.id)
          AND NOT EXISTS (SELECT 1 FROM native_voice_owner_transfers p WHERE p.id=o.previous_id AND p.phase!='retired')`.execute(
    trx
  );
  const counts = await sql<{ room: number; account: number; occupied: boolean; companion: boolean }>`
        SELECT COALESCE(BOOL_OR(room_id=${roomId} AND media_revision=${revision} AND peer_id=${peerId}),false) AS occupied,
          COALESCE(BOOL_OR(NOT is_owner AND room_id=${roomId} AND media_revision=${revision} AND peer_id=${peerId}),false) AS companion,
          COUNT(*) FILTER(WHERE room_id=${roomId} AND media_revision=${revision} AND peer_id!=${peerId})::int AS room,
          COUNT(DISTINCT (room_id,peer_id)) FILTER(WHERE account_id=${accountId} AND (room_id,peer_id)!=(${roomId},${peerId}))::int AS account
        FROM (
          SELECT room_id,media_revision,peer_id,account_id,is_owner FROM native_voice_leases WHERE room_id=${roomId} OR account_id=${accountId}
          UNION
          SELECT room_id,media_revision,peer_id,account_id,true FROM native_voice_owner_transfers WHERE phase!='retired' AND (room_id=${roomId} OR account_id=${accountId})
        ) occupied`.execute(trx);
  return counts.rows[0];
}

export function createVoiceOwnerRepository(db: Database) {
  const byId = (id: string) =>
    db.selectFrom('native_voice_owner_transfers').selectAll().where('id', '=', id).executeTakeFirst();
  const lease = (id: string) =>
    db
      .selectFrom('native_voice_leases')
      .selectAll()
      .where('id', '=', id)
      .where('is_owner', '=', true)
      .executeTakeFirst();

  async function begin(body: NativeVoiceOwnerRequest, accountId: string, cap: number) {
    return db.transaction().execute(async (trx) => {
      const { roomId, peerId, generation, operationId, previousLeaseId, target } = body;
      await lockPrincipal(trx, roomId, { principalType: 'account', principalId: accountId });
      await sql`select pg_advisory_xact_lock(hashtextextended(${'native-voice:' + accountId}, 0))`.execute(trx);
      const room = await trx
        .selectFrom('rooms')
        .select(['media_revision', 'media_region'])
        .where('id', '=', roomId)
        .where('kind', '=', 'main')
        .where('deleted_at', 'is', null)
        .forNoKeyUpdate()
        .executeTakeFirst();
      if (!room) return null;
      // Changing region does not establish that the previous SFU has drained
      // its canonical sockets. Managed admission starts only on a fresh room.
      const prior = await trx
        .selectFrom('native_voice_owner_rooms')
        .select('room_id')
        .where('room_id', '=', roomId)
        .where('media_revision', '!=', room.media_revision)
        .executeTakeFirst();
      if (prior) return null;
      await trx
        .insertInto('native_voice_owner_rooms')
        .values({ room_id: roomId, media_revision: room.media_revision, mode: 'managed' })
        .onConflict((conflict) => conflict.doNothing())
        .execute();
      const mode = await trx
        .selectFrom('native_voice_owner_rooms')
        .select('mode')
        .where('room_id', '=', roomId)
        .where('media_revision', '=', room.media_revision)
        .forUpdate()
        .executeTakeFirstOrThrow();
      if (mode.mode !== 'managed') return null;
      const canonical = await trx
        .selectFrom('native_voice_canonical_seats')
        .select('peer_id')
        .where('room_id', '=', roomId)
        .where('media_revision', '=', room.media_revision)
        .where('peer_id', '=', peerId)
        .executeTakeFirst();
      if (canonical) return null;
      const existing = await trx
        .selectFrom('native_voice_owner_transfers')
        .selectAll()
        .where('room_id', '=', roomId)
        .where('peer_id', '=', peerId)
        .where('operation_id', '=', operationId)
        .executeTakeFirst();
      if (existing) {
        if (
          existing.account_id !== accountId ||
          existing.generation !== generation ||
          existing.media_revision !== room.media_revision ||
          existing.previous_id !== previousLeaseId ||
          existing.target !== target ||
          ['retiring', 'retired'].includes(existing.phase)
        )
          return null;
        if (existing.phase === 'preparing' && +existing.bootstrap_expires_at <= Date.now()) {
          // A preparing transfer has never issued a token. A slow predecessor
          // cleanup may need a fresh bootstrap window without a second lease.
          const now = new Date();
          return trx
            .updateTable('native_voice_owner_transfers')
            .set({ issued_at: now, bootstrap_expires_at: new Date(+now + 60_000) })
            .where('id', '=', existing.id)
            .where('phase', '=', 'preparing')
            .returningAll()
            .executeTakeFirst();
        }
        return existing;
      }
      const previous = previousLeaseId
        ? await trx
            .selectFrom('native_voice_owner_transfers')
            .selectAll()
            .where('id', '=', previousLeaseId)
            .where('peer_id', '=', peerId)
            .where('account_id', '=', accountId)
            .where('room_id', '=', roomId)
            .where('media_revision', '=', room.media_revision)
            .forUpdate()
            .executeTakeFirst()
        : null;
      if (previousLeaseId && !previous) return null;
      if (previous?.phase === 'preparing' && previous.previous_id) {
        const predecessor = await trx
          .selectFrom('native_voice_owner_transfers')
          .select('phase')
          .where('id', '=', previous.previous_id)
          .executeTakeFirst();
        if (predecessor?.phase !== 'retired') return null;
      }
      const capacity = await voiceReservationCapacity(trx, roomId, room.media_revision, peerId, accountId);
      if (!capacity || capacity.companion || capacity.room >= cap || capacity.account >= 2) return null;
      await trx
        .insertInto('livekit_gate_principal_epochs')
        .values({ room_id: roomId, principal_type: 'account', principal_id: accountId, epoch: 0 })
        .onConflict((conflict) => conflict.doNothing())
        .execute();
      const principal = await trx
        .selectFrom('livekit_gate_principal_epochs')
        .select('epoch')
        .where('room_id', '=', roomId)
        .where('principal_type', '=', 'account')
        .where('principal_id', '=', accountId)
        .forShare()
        .executeTakeFirstOrThrow();
      const now = new Date();
      const next = await trx
        .insertInto('native_voice_owner_transfers')
        .values({
          ...room,
          id: randomUUID(),
          room_id: roomId,
          peer_id: peerId,
          account_id: accountId,
          generation,
          operation_id: operationId,
          previous_id: previousLeaseId,
          target,
          phase: 'preparing',
          issued_at: now,
          bootstrap_expires_at: new Date(+now + 60_000),
          principal_epoch: principal.epoch
        })
        .onConflict((conflict) => conflict.doNothing())
        .returningAll()
        .executeTakeFirst();
      if (!next) return null;
      if (previous) await retireVoiceOwner(trx, previous);
      return next;
    });
  }

  async function prepare(owner: VoiceOwner, hash: string, mixedCompatible = false) {
    return db.transaction().execute(async (trx) => {
      await lockPrincipal(trx, owner.room_id, { principalType: 'account', principalId: owner.account_id });
      const room = await trx
        .selectFrom('native_voice_owner_rooms')
        .select('mode')
        .where('room_id', '=', owner.room_id)
        .where('media_revision', '=', owner.media_revision)
        .forUpdate()
        .executeTakeFirst();
      if (room?.mode !== 'managed') return false;
      const state = await trx
        .selectFrom('native_voice_owner_transfers')
        .selectAll()
        .where('id', '=', owner.id)
        .forUpdate()
        .executeTakeFirstOrThrow();
      if (state.phase !== 'preparing') return ['ready', 'granting', 'active'].includes(state.phase);
      if (+state.bootstrap_expires_at <= Date.now()) return false;
      if (state.previous_id) {
        const retired = await trx
          .selectFrom('native_voice_owner_transfers')
          .select('phase')
          .where('id', '=', state.previous_id)
          .executeTakeFirst();
        if (retired?.phase !== 'retired') return false;
      }
      const epoch = await trx
        .selectFrom('livekit_gate_principal_epochs')
        .select('epoch')
        .where('room_id', '=', owner.room_id)
        .where('principal_type', '=', 'account')
        .where('principal_id', '=', owner.account_id)
        .forShare()
        .executeTakeFirst();
      if (epoch?.epoch !== owner.principal_epoch) return false;
      const lease = await trx
        .insertInto('native_voice_leases')
        .values({
          id: owner.id,
          account_id: owner.account_id,
          room_id: owner.room_id,
          peer_id: owner.peer_id,
          generation: owner.generation,
          media_region: owner.media_region,
          media_revision: owner.media_revision,
          is_owner: true,
          expires_at: owner.bootstrap_expires_at,
          valid_until: new Date(Date.now() + 5000)
        })
        .onConflict((conflict) => conflict.doNothing())
        .returning('id')
        .executeTakeFirst();
      if (!lease) return false;
      await trx
        .insertInto('livekit_gate_credentials')
        .values({
          id: owner.id,
          room_id: owner.room_id,
          peer_id: nativeVoiceOwnerIdentity(owner.peer_id, owner.id),
          principal_type: 'account',
          principal_id: owner.account_id,
          principal_epoch: owner.principal_epoch,
          credential_hash: hash,
          ...(mixedCompatible && { metadata: { mixedCompatible: true } }),
          created_at: owner.issued_at,
          expires_at: owner.bootstrap_expires_at
        })
        .execute();
      await trx
        .updateTable('native_voice_owner_transfers')
        .set({ phase: 'ready' })
        .where('id', '=', owner.id)
        .execute();
      return true;
    });
  }

  function liveOwner(id?: string) {
    return db
      .selectFrom('native_voice_owner_transfers as o')
      .innerJoin('native_voice_owner_rooms as m', (j) =>
        j.onRef('m.room_id', '=', 'o.room_id').onRef('m.media_revision', '=', 'o.media_revision')
      )
      .innerJoin('rooms as r', 'r.id', 'o.room_id')
      .innerJoin('native_voice_leases as l', 'l.id', 'o.id')
      .innerJoin('livekit_gate_credentials as c', (j) =>
        j.on((eb) => eb('c.id', '=', sql<string>`${eb.ref('o.id')}::text`))
      )
      .innerJoin('livekit_gate_principal_epochs as e', (j) =>
        j
          .onRef('e.room_id', '=', 'c.room_id')
          .onRef('e.principal_type', '=', 'c.principal_type')
          .onRef('e.principal_id', '=', 'c.principal_id')
      )
      .$if(id !== undefined, (query) => query.where('o.id', '=', id ?? ''))
      .where('m.mode', '=', 'managed')
      .where('r.kind', '=', 'main')
      .where('r.deleted_at', 'is', null)
      .whereRef('r.media_revision', '=', 'o.media_revision')
      .whereRef('r.media_region', '=', 'o.media_region')
      .where('o.phase', 'in', ['ready', 'granting', 'active'])
      .where('l.retired_at', 'is', null)
      .where('l.valid_until', '>', sql<Date>`clock_timestamp()`)
      .where('l.expires_at', '>', sql<Date>`clock_timestamp()`)
      .where('c.revoked_at', 'is', null)
      .where('c.expires_at', '>', sql<Date>`clock_timestamp()`)
      .whereRef('e.epoch', '=', 'o.principal_epoch')
      .whereRef('c.principal_epoch', '=', 'e.epoch')
      .where((eb) =>
        eb.not(
          eb.exists(
            eb
              .selectFrom('room_server_mutes as s')
              .select('s.room_id')
              .whereRef('s.room_id', '=', 'o.room_id')
              .where('s.principal_type', '=', 'account')
              .whereRef('s.principal_id', '=', 'o.account_id')
          )
        )
      );
  }

  function bound(claims: GateClaims, media: RoomMediaAssignment) {
    return liveOwner(claims.cid)
      .where('o.room_id', '=', claims.room)
      .where('o.peer_id', '=', claims.peer)
      .where('o.account_id', '=', claims.pId)
      .where('o.principal_epoch', '=', claims.pEpoch)
      .where('o.media_revision', '=', media.revision)
      .where('o.media_region', '=', media.region);
  }
  async function ownerWindow(claims: GateClaims, media: RoomMediaAssignment) {
    if (claims.owner !== true || claims.pType !== 'account') return null;
    const row = await bound(claims, media).select(['l.valid_until', 'l.expires_at']).executeTakeFirst();
    return row?.valid_until
      ? { deadline: Math.min(+row.valid_until, +row.expires_at), expiresAt: +row.expires_at }
      : null;
  }
  async function consumeOwnerForward(claims: GateClaims, media: RoomMediaAssignment) {
    if (claims.owner !== true || claims.pType !== 'account') return false;
    const row = await db
      .updateTable('native_voice_owner_transfers')
      .set({ forwarded_at: sql`clock_timestamp()` })
      .where('id', '=', claims.cid)
      .where('phase', '=', 'ready')
      .where('forwarded_at', 'is', null)
      .where('id', 'in', bound(claims, media).select('o.id'))
      .returning('id')
      .executeTakeFirst();
    return Boolean(row);
  }
  async function claimGrant(owner: VoiceOwner, sid: string) {
    const row = await db
      .updateTable('native_voice_owner_transfers')
      .set({ phase: 'granting', participant_sid: sid })
      .where('id', '=', owner.id)
      .where('phase', '=', 'ready')
      .where('forwarded_at', 'is not', null)
      .where('id', 'in', liveOwner(owner.id).select('o.id'))
      .returning('id')
      .executeTakeFirst();
    return Boolean(row);
  }
  async function finishGrant(owner: VoiceOwner, sid: string) {
    return db.transaction().execute(async (trx) => {
      const row = await trx
        .updateTable('native_voice_owner_transfers')
        .set({ phase: 'active' })
        .where('id', '=', owner.id)
        .where('phase', '=', 'granting')
        .where('participant_sid', '=', sid)
        .where('id', 'in', liveOwner(owner.id).select('o.id'))
        .returning('id')
        .executeTakeFirst();
      if (row) await bumpMapping(trx, owner.room_id, owner.media_revision);
      return Boolean(row);
    });
  }
  async function retireOwner(owner: VoiceOwner) {
    await db.transaction().execute(async (trx) => {
      const row = await trx
        .selectFrom('native_voice_owner_transfers')
        .selectAll()
        .where('id', '=', owner.id)
        .forUpdate()
        .executeTakeFirstOrThrow();
      await retireVoiceOwner(trx, row);
    });
  }
  async function setRawVideo(owner: VoiceOwner, sources: readonly ('camera' | 'screen_share')[]) {
    return db.transaction().execute(async (trx) => {
      const row = await trx
        .updateTable('native_voice_owner_transfers')
        .set({ raw_video_sources: [...sources] })
        .where('id', '=', owner.id)
        .where('phase', '=', 'active')
        .where('id', 'in', liveOwner(owner.id).select('o.id'))
        .returning('id')
        .executeTakeFirst();
      if (row) await bumpMapping(trx, owner.room_id, owner.media_revision);
      return Boolean(row);
    });
  }
  async function confirmRetired(id: string) {
    await db.transaction().execute(async (trx) => {
      const row = await trx
        .updateTable('native_voice_owner_transfers')
        .set({ phase: 'retired' })
        .where('id', '=', id)
        .where('phase', '=', 'retiring')
        .returning('id')
        .executeTakeFirst();
      if (row)
        await trx.deleteFrom('native_voice_leases').where('id', '=', id).where('retired_at', 'is not', null).execute();
    });
  }
  async function startLegacy(
    roomId: string,
    expected?: { id: string; accountId: string; peerId: string; current: () => boolean }
  ) {
    return db.transaction().execute(async (trx) => {
      const room = await trx
        .selectFrom('rooms')
        .select('media_revision')
        .where('id', '=', roomId)
        .where('kind', '=', 'main')
        .forUpdate()
        .executeTakeFirst();
      if (!room) return null;
      const revision = room.media_revision;
      if (expected) {
        const head = await trx
          .selectFrom('native_voice_owner_transfers as o')
          .select('o.id')
          .where('o.room_id', '=', roomId)
          .where('o.peer_id', '=', expected.peerId)
          .where('o.account_id', '=', expected.accountId)
          .where('o.id', '=', expected.id)
          .where((eb) =>
            eb.not(
              eb.exists(
                eb
                  .selectFrom('native_voice_owner_transfers as newer')
                  .select('newer.id')
                  .whereRef('newer.room_id', '=', 'o.room_id')
                  .whereRef('newer.peer_id', '=', 'o.peer_id')
                  .whereRef('newer.media_revision', '>', 'o.media_revision')
              )
            )
          )
          .where((eb) =>
            eb.not(
              eb.exists(
                eb.selectFrom('native_voice_owner_transfers as s').select('s.id').whereRef('s.previous_id', '=', 'o.id')
              )
            )
          )
          .executeTakeFirst();
        if (!head || !expected.current()) return 'stale' as const;
        await trx
          .insertInto('native_voice_canonical_seats')
          .values({ room_id: roomId, media_revision: revision, peer_id: expected.peerId })
          .onConflict((c) => c.doNothing())
          .execute();
        const owners = await trx
          .selectFrom('native_voice_owner_transfers')
          .selectAll()
          .where('room_id', '=', roomId)
          .where('peer_id', '=', expected.peerId)
          .where('phase', '!=', 'retired')
          .orderBy('id')
          .forUpdate()
          .execute();
        for (const owner of owners) await retireVoiceOwner(trx, owner);
        return { revision, owners };
      }
      await trx
        .insertInto('native_voice_owner_rooms')
        .values({ room_id: roomId, media_revision: revision, mode: 'legacy' })
        .onConflict((c) => c.doNothing())
        .execute();
      const mode = await trx
        .selectFrom('native_voice_owner_rooms')
        .select('mode')
        .where('room_id', '=', roomId)
        .where('media_revision', '=', revision)
        .forUpdate()
        .executeTakeFirstOrThrow();
      if (mode.mode === 'legacy') {
        const pending = await trx
          .selectFrom('native_voice_owner_transfers')
          .select('id')
          .where('room_id', '=', roomId)
          .where('phase', '!=', 'retired')
          .executeTakeFirst();
        if (!pending) return null;
      }
      if (mode.mode === 'managed') {
        await trx
          .updateTable('native_voice_owner_rooms')
          .set({ mode: 'draining' })
          .where('room_id', '=', roomId)
          .where('media_revision', '=', revision)
          .execute();
        await bumpMapping(trx, roomId, revision);
      }
      const owners = await trx
        .selectFrom('native_voice_owner_transfers')
        .selectAll()
        .where('room_id', '=', roomId)
        .where('phase', '!=', 'retired')
        .orderBy('id')
        .forUpdate()
        .execute();
      for (const owner of owners) await retireVoiceOwner(trx, owner);
      return { revision, owners };
    });
  }
  async function finishLegacy(roomId: string, revision: number) {
    const mode = await db
      .updateTable('native_voice_owner_rooms')
      .set({ mode: 'legacy' })
      .where('room_id', '=', roomId)
      .where('media_revision', '=', revision)
      .where('mode', 'in', ['legacy', 'draining'])
      .where((eb) =>
        eb.not(
          eb.exists(
            eb
              .selectFrom('native_voice_owner_transfers')
              .select('id')
              .where('room_id', '=', roomId)
              .where('phase', '!=', 'retired')
          )
        )
      )
      .returning('mode')
      .executeTakeFirst();
    if (!mode) throw new Error('Voice owner downgrade remains pending');
  }
  async function mapping(room: string): Promise<NativeVoiceOwners | undefined> {
    // The gate can expire a lease while the API is down. Invalidate the
    // durable mapping before serving its first snapshot following a restart.
    const authorized = liveOwner().where('o.room_id', '=', room).select('o.id');
    const snapshot = () =>
      sql<{
        media_revision: number;
        mapping_revision: string;
        owner_id: string | null;
        peer_id: string | null;
        invalid: boolean;
        invalid_media: boolean;
        child_id: string | null;
        sources: NativeVoiceMediaSource[] | null;
        raw_video_sources: ('camera' | 'screen_share')[] | null;
      }>`
      SELECT m.media_revision,m.mapping_revision,o.id AS owner_id,o.peer_id,c.id AS child_id,c.sources,o.raw_video_sources,
        (c.id IS NOT NULL AND (EXISTS(SELECT 1 FROM native_voice_mixed_blocks b WHERE b.room_id=m.room_id) OR c.expires_at<=clock_timestamp() OR gate.revoked_at IS NOT NULL OR gate.expires_at<=clock_timestamp() OR gate.id IS NULL)) AS invalid_media,
        (o.id IS NOT NULL AND o.id NOT IN (${authorized})) AS invalid FROM native_voice_owner_rooms m
      JOIN rooms r ON r.id=m.room_id AND r.media_revision=m.media_revision
      LEFT JOIN native_voice_owner_transfers o ON o.room_id=m.room_id AND o.media_revision=m.media_revision AND o.phase='active' AND m.mode='managed'
      LEFT JOIN native_voice_media_leases c ON c.owner_id=o.id AND c.phase='active'
      LEFT JOIN livekit_gate_credentials gate ON gate.id=c.id::text
      WHERE m.room_id=${room} AND m.mapping_revision > 0 ORDER BY o.peer_id
    `.execute(db);
    let rows = await snapshot();
    if (rows.rows.some((row) => row.invalid_media)) {
      // A stale snapshot must never hide an already-issued revision. A phase
      // transition invalidates cached client mappings and schedules the cutoff.
      await sql`UPDATE native_voice_media_leases c SET phase='retiring'
        FROM native_voice_owner_transfers o JOIN native_voice_owner_rooms m ON m.room_id=o.room_id AND m.media_revision=o.media_revision
        WHERE c.owner_id=o.id AND o.room_id=${room} AND c.phase='active'
          AND (EXISTS(SELECT 1 FROM native_voice_mixed_blocks b WHERE b.room_id=m.room_id) OR c.expires_at<=clock_timestamp() OR NOT EXISTS(
            SELECT 1 FROM livekit_gate_credentials g WHERE g.id=c.id::text AND g.revoked_at IS NULL AND g.expires_at>clock_timestamp()))`.execute(
        db
      );
      rows = await snapshot();
      if (rows.rows.some((row) => row.invalid_media)) return undefined;
    }
    if (rows.rows.some((row) => row.invalid)) {
      await db.transaction().execute(async (trx) => {
        const invalid = await trx
          .selectFrom('native_voice_owner_transfers')
          .selectAll()
          .where('room_id', '=', room)
          .where('phase', '=', 'active')
          .where('id', 'not in', authorized)
          .orderBy('id')
          .forUpdate()
          .execute();
        for (const row of invalid) await retireVoiceOwner(trx, row);
      });
      rows = await snapshot();
      if (rows.rows.some((row) => row.invalid)) return undefined;
    }
    const first = rows.rows[0];
    if (!first) return undefined;
    return {
      version: 2,
      mediaRevision: first.media_revision,
      revision: Number(first.mapping_revision),
      owners: rows.rows.flatMap((row) =>
        row.owner_id && row.peer_id
          ? [
              {
                peerId: row.peer_id,
                identity: nativeVoiceOwnerIdentity(row.peer_id, row.owner_id),
                ...(row.raw_video_sources?.length && { rawVideo: row.raw_video_sources }),
                ...(row.child_id &&
                  row.sources && {
                    media: { identity: nativeVoiceMediaIdentity(row.peer_id, row.child_id), sources: row.sources }
                  })
              }
            ]
          : []
      )
    };
  }
  async function eligible(room: string, peer: string) {
    const result = await sql<{ ok: boolean }>`SELECT
      COALESCE(m.mode,'managed')='managed' AND NOT EXISTS (
        SELECT 1 FROM native_voice_owner_rooms old WHERE old.room_id=r.id AND old.media_revision!=r.media_revision) AND NOT EXISTS (
        SELECT 1 FROM native_voice_canonical_seats s WHERE s.room_id=r.id AND s.media_revision=r.media_revision AND s.peer_id=${peer})
      AS ok FROM rooms r LEFT JOIN native_voice_owner_rooms m ON m.room_id=r.id AND m.media_revision=r.media_revision
      WHERE r.id=${room} AND r.kind='main' AND r.deleted_at IS NULL`.execute(db);
    return result.rows[0]?.ok === true;
  }
  async function forPeer(roomId: string, peerId: string) {
    return db
      .selectFrom('native_voice_owner_transfers')
      .selectAll()
      .where('room_id', '=', roomId)
      .where('peer_id', '=', peerId)
      .where('phase', '!=', 'retired')
      .execute();
  }
  async function rawVideoPublishers(roomId: string) {
    return db
      .selectFrom('native_voice_owner_transfers')
      .selectAll()
      .where('room_id', '=', roomId)
      .where('phase', '!=', 'retired')
      .where(sql<boolean>`cardinality(raw_video_sources) > 0`)
      .execute();
  }
  async function latest(roomId: string, peerId: string, accountId: string, includePrevious = false) {
    return db
      .selectFrom('native_voice_owner_transfers as o')
      .innerJoin('rooms as r', 'r.id', 'o.room_id')
      .selectAll('o')
      .where('o.room_id', '=', roomId)
      .where('o.peer_id', '=', peerId)
      .where('o.account_id', '=', accountId)
      .$if(!includePrevious, (q) => q.whereRef('o.media_revision', '=', 'r.media_revision'))
      .orderBy('o.media_revision', 'desc')
      .where((eb) =>
        eb.not(
          eb.exists(
            eb.selectFrom('native_voice_owner_transfers as s').select('s.id').whereRef('s.previous_id', '=', 'o.id')
          )
        )
      )
      .executeTakeFirst();
  }
  return {
    byId,
    authorizedIds: (id?: string) => liveOwner(id).select('o.id'),
    lease,
    latest,
    begin,
    prepare,
    ownerWindow,
    consumeOwnerForward,
    claimGrant,
    finishGrant,
    setRawVideo,
    retireOwner,
    confirmRetired,
    startLegacy,
    finishLegacy,
    mapping,
    eligible,
    forPeer,
    rawVideoPublishers
  };
}
