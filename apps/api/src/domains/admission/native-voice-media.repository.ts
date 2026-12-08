import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import type { NativeVoiceMediaRequest } from '@voiceroom/shared/contracts/admission';
import { nativeVoiceMediaIdentity } from '@voiceroom/shared/validation';
import type { Database } from '../../platform/db/kysely.ts';
import { createVoiceOwnerRepository } from './native-voice-owner.repository.ts';
import { lockPrincipal } from './gate-credential.repository.ts';
import type { GateClaims } from './gate-credential-signer.ts';
import type { RoomMediaAssignment } from './livekit-config.ts';

export const orderedMediaSources = (sources: readonly string[]) =>
  (['camera', 'screen_share', 'screen_share_audio'] as const).filter((source) => sources.includes(source));

export function createNativeVoiceMediaRepository(db: Database) {
  function records(trx: Database = db) {
    return trx
      .selectFrom('native_voice_media_leases as c')
      .innerJoin('native_voice_owner_transfers as o', 'o.id', 'c.owner_id')
      .selectAll('c')
      .select([
        'o.room_id',
        'o.peer_id',
        'o.generation',
        'o.account_id',
        'o.media_region',
        'o.media_revision',
        'o.principal_epoch'
      ]);
  }
  function live(trx: Database = db) {
    return records(trx)
      .innerJoin('native_voice_owner_rooms as m', (j) =>
        j.onRef('m.room_id', '=', 'o.room_id').onRef('m.media_revision', '=', 'o.media_revision')
      )
      .innerJoin('native_voice_leases as l', 'l.id', 'o.id')
      .innerJoin('livekit_gate_credentials as gate', (j) =>
        j.on((eb) => eb('gate.id', '=', sql<string>`${eb.ref('c.id')}::text`))
      )
      .where('c.phase', 'in', ['ready', 'granting', 'active'])
      .where('c.expires_at', '>', sql<Date>`clock_timestamp()`)
      .where('gate.revoked_at', 'is', null)
      .where('gate.expires_at', '>', sql<Date>`clock_timestamp()`)
      .where((eb) =>
        eb.not(
          eb.exists(
            eb.selectFrom('native_voice_mixed_blocks as b').select('b.room_id').whereRef('b.room_id', '=', 'o.room_id')
          )
        )
      )
      .where('o.phase', '=', 'active')
      .where('o.target', '=', 'native')
      .where('o.id', 'in', createVoiceOwnerRepository(trx).authorizedIds());
  }
  const byId = (id: string) => records().where('c.id', '=', id).executeTakeFirst();
  const forOwner = (id: string) => records().where('c.owner_id', '=', id).where('c.phase', '!=', 'retired').execute();
  async function begin(request: NativeVoiceMediaRequest, accountId: string) {
    const sources = orderedMediaSources(request.sources);
    if (
      sources.length !== request.sources.length ||
      (sources.includes('screen_share_audio') && !sources.includes('screen_share'))
    )
      return null;
    return db.transaction().execute(async (trx) => {
      await lockPrincipal(trx, request.roomId, { principalType: 'account', principalId: accountId });
      // Serialize incompatible ingress without holding the mapping row while
      // waiting for an owner that may itself need to bump that mapping.
      await sql`select pg_advisory_xact_lock(hashtextextended(${'native-media:' + request.roomId},0))`.execute(trx);
      const mode = await trx
        .selectFrom('native_voice_owner_rooms')
        .select('media_revision')
        .where('room_id', '=', request.roomId)
        .where('mode', '=', 'managed')
        .where((eb) =>
          eb.not(
            eb.exists(
              eb
                .selectFrom('native_voice_mixed_blocks as b')
                .select('b.room_id')
                .where('b.room_id', '=', request.roomId)
            )
          )
        )
        .executeTakeFirst();
      if (!mode) return null;
      const owner = await trx
        .selectFrom('native_voice_owner_transfers')
        .selectAll()
        .where('id', '=', request.leaseId)
        .where('room_id', '=', request.roomId)
        .where('media_revision', '=', mode.media_revision)
        .where('peer_id', '=', request.peerId)
        .where('account_id', '=', accountId)
        .where('generation', '=', request.generation)
        .where('phase', '=', 'active')
        .where('target', '=', 'native')
        .where('id', 'in', createVoiceOwnerRepository(trx).authorizedIds())
        .forUpdate()
        .executeTakeFirst();
      if (!owner) return null;
      const old = await records(trx)
        .where('c.owner_id', '=', owner.id)
        .where('c.operation_id', '=', request.operationId)
        .executeTakeFirst();
      if (old)
        return !['retiring', 'retired'].includes(old.phase) &&
          old.sources.join() === sources.join() &&
          +old.bootstrap_expires_at > Date.now()
          ? old
          : null;
      const now = new Date(),
        expiry = new Date(+now + 60_000);
      const row = await trx
        .insertInto('native_voice_media_leases')
        .values({
          id: randomUUID(),
          owner_id: owner.id,
          operation_id: request.operationId,
          sources,
          phase: 'preparing',
          issued_at: now,
          bootstrap_expires_at: expiry,
          expires_at: expiry
        })
        .onConflict((c) => c.doNothing())
        .returning('id')
        .executeTakeFirst();
      return row ? records(trx).where('c.id', '=', row.id).executeTakeFirst() : null;
    });
  }
  async function prepare(row: MediaLease, hash: string) {
    return db.transaction().execute(async (trx) => {
      await lockPrincipal(trx, row.room_id, { principalType: 'account', principalId: row.account_id });
      const child = await trx
        .selectFrom('native_voice_media_leases')
        .selectAll()
        .where('id', '=', row.id)
        .forUpdate()
        .executeTakeFirst();
      if (!child || +child.bootstrap_expires_at <= Date.now()) return false;
      if (child.phase !== 'preparing')
        return Boolean(
          await live(trx).where('c.id', '=', row.id).where('gate.credential_hash', '=', hash).executeTakeFirst()
        );
      await trx
        .insertInto('livekit_gate_credentials')
        .values({
          id: row.id,
          room_id: row.room_id,
          peer_id: nativeVoiceMediaIdentity(row.peer_id, row.id),
          principal_type: 'account',
          principal_id: row.account_id,
          principal_epoch: row.principal_epoch,
          credential_hash: hash,
          created_at: row.issued_at,
          expires_at: row.bootstrap_expires_at
        })
        .execute();
      await trx.updateTable('native_voice_media_leases').set({ phase: 'ready' }).where('id', '=', row.id).execute();
      return Boolean(await live(trx).where('c.id', '=', row.id).executeTakeFirst());
    });
  }
  function bound(claims: GateClaims & { mediaOwner: string }, media: RoomMediaAssignment) {
    return live()
      .where('c.id', '=', claims.cid)
      .where('o.id', '=', claims.mediaOwner)
      .where('o.peer_id', '=', claims.peer)
      .where('o.room_id', '=', claims.room)
      .where('o.account_id', '=', claims.pId)
      .where('o.principal_epoch', '=', claims.pEpoch)
      .where('o.media_revision', '=', media.revision)
      .where('o.media_region', '=', media.region)
      .where('c.sources', '=', sql<string[]>`${sql.val([...(claims.mediaSources ?? [])])}::text[]`);
  }
  function valid(claims: GateClaims): claims is GateClaims & { mediaOwner: string } {
    return claims.pType === 'account' && Boolean(claims.mediaOwner) && Array.isArray(claims.mediaSources);
  }
  async function window(claims: GateClaims, media: RoomMediaAssignment) {
    if (!valid(claims)) return null;
    const row = await bound(claims, media).select('l.valid_until').executeTakeFirst();
    return row?.valid_until
      ? { deadline: Math.min(+row.valid_until, +row.expires_at), expiresAt: +row.expires_at }
      : null;
  }
  async function allowsForward(claims: GateClaims, media: RoomMediaAssignment) {
    return (
      valid(claims) &&
      Boolean(
        await bound(claims, media).where('c.phase', '=', 'ready').where('c.forwarded_at', 'is', null).executeTakeFirst()
      )
    );
  }
  async function consumeForward(claims: GateClaims, media: RoomMediaAssignment) {
    if (!valid(claims)) return false;
    return Boolean(
      await db
        .updateTable('native_voice_media_leases')
        .set({ forwarded_at: sql`clock_timestamp()` })
        .where('id', '=', claims.cid)
        .where('phase', '=', 'ready')
        .where('forwarded_at', 'is', null)
        .where('id', 'in', bound(claims, media).clearSelect().select('c.id'))
        .returning('id')
        .executeTakeFirst()
    );
  }
  async function recover(room: string, identities: readonly string[], media: RoomMediaAssignment) {
    if (!identities.length) return [];
    const rows = await live()
      .select(['l.valid_until', 'gate.peer_id as identity'])
      .where('o.room_id', '=', room)
      .where('o.media_revision', '=', media.revision)
      .where('o.media_region', '=', media.region)
      .where('gate.peer_id', 'in', identities)
      .execute();
    return rows.flatMap((r) =>
      r.valid_until
        ? [
            {
              id: r.id,
              identity: r.identity,
              deadline: Math.min(+r.valid_until, +r.expires_at),
              expiresAt: +r.expires_at
            }
          ]
        : []
    );
  }
  async function grant(row: MediaLease, sid: string, finish: boolean) {
    return Boolean(
      await db
        .updateTable('native_voice_media_leases')
        .set({ phase: finish ? 'active' : 'granting', participant_sid: sid })
        .where('id', '=', row.id)
        .where('phase', '=', finish ? 'granting' : 'ready')
        .where('forwarded_at', 'is not', null)
        .$if(finish, (q) => q.where('participant_sid', '=', sid))
        .where('id', 'in', live().clearSelect().select('c.id'))
        .returning('id')
        .executeTakeFirst()
    );
  }
  async function renew(row: MediaLease) {
    return db.transaction().execute(async (trx) => {
      const expiry = new Date(Date.now() + 60_000);
      const child = await trx
        .updateTable('native_voice_media_leases')
        .set({ expires_at: expiry })
        .where('id', '=', row.id)
        .where('phase', '=', 'active')
        .where('id', 'in', live(trx).clearSelect().select('c.id'))
        .returning('id')
        .executeTakeFirst();
      if (!child) return null;
      await trx
        .updateTable('livekit_gate_credentials')
        .set({ expires_at: expiry })
        .where('id', '=', row.id)
        .where('revoked_at', 'is', null)
        .execute();
      return expiry;
    });
  }
  async function retire(row: MediaLease) {
    await db.transaction().execute(async (trx) => {
      await trx
        .updateTable('native_voice_media_leases')
        .set({ phase: 'retiring' })
        .where('id', '=', row.id)
        .where('phase', '!=', 'retired')
        .execute();
      await trx
        .updateTable('livekit_gate_credentials')
        .set({ revoked_at: new Date() })
        .where('id', '=', row.id)
        .where('revoked_at', 'is', null)
        .execute();
    });
  }
  const confirmed = (id: string) =>
    db
      .updateTable('native_voice_media_leases')
      .set({ phase: 'retired' })
      .where('id', '=', id)
      .where('phase', '=', 'retiring')
      .execute();
  const stale = (all = false) =>
    records()
      .where('c.phase', '!=', 'retired')
      .$if(!all, (q) =>
        q.where((eb) =>
          eb.or([
            eb('c.phase', '=', 'retiring'),
            eb('c.expires_at', '<=', sql<Date>`clock_timestamp()`),
            eb('o.phase', '!=', 'active'),
            eb.and([eb('c.phase', '!=', 'preparing'), eb('c.id', 'not in', live().clearSelect().select('c.id'))])
          ])
        )
      )
      .execute();
  async function disable(room: string) {
    return db.transaction().execute(async (trx) => {
      await sql`select pg_advisory_xact_lock(hashtextextended(${'native-media:' + room},0))`.execute(trx);
      await sql`INSERT INTO native_voice_mixed_blocks(room_id,media_revision)
        SELECT id,media_revision FROM rooms WHERE id=${room} AND kind='main' ON CONFLICT DO NOTHING`.execute(trx);
      return records(trx).where('o.room_id', '=', room).where('c.phase', '!=', 'retired').execute();
    });
  }
  async function eligible(room: string) {
    return !(await db
      .selectFrom('native_voice_mixed_blocks')
      .select('room_id')
      .where('room_id', '=', room)
      .executeTakeFirst());
  }
  return {
    begin,
    prepare,
    byId,
    forOwner,
    window,
    allowsForward,
    consumeForward,
    recover,
    grant,
    renew,
    retire,
    confirmed,
    stale,
    disable,
    eligible
  };
}
export type MediaLease = NonNullable<Awaited<ReturnType<ReturnType<typeof createNativeVoiceMediaRepository>['byId']>>>;
