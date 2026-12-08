import { randomUUID } from 'node:crypto';
import { sql, type Selectable } from 'kysely';
import type { NativeVoiceMediaSource } from '@voiceroom/shared/contracts/admission';
import { isUuid, nativeVoiceMediaIdentity } from '@voiceroom/shared/validation';
import type { Database } from '../../platform/db/kysely.ts';
import type { PrivateCallMediaLeases } from '../../platform/db/schema.ts';
import { callGateAllows } from './call-gate.repository.ts';
import { lockPrincipal } from './gate-credential.repository.ts';
import type { GateClaims } from './gate-credential-signer.ts';
import type { PrivateCallOwner } from './private-call-owner.repository.ts';

export type PrivateCallMediaLease = Selectable<PrivateCallMediaLeases> &
  Pick<PrivateCallOwner, 'room_id' | 'call_id' | 'account_id' | 'peer_id' | 'remote_peer_id' | 'principal_epoch'>;

export function createPrivateCallMediaRepository(db: Database) {
  function records(trx: Database) {
    return trx
      .selectFrom('private_call_media_leases as c')
      .innerJoin('private_call_owners as o', 'o.id', 'c.owner_id')
      .selectAll('c')
      .select(['o.room_id', 'o.call_id', 'o.account_id', 'o.peer_id', 'o.remote_peer_id', 'o.principal_epoch']);
  }

  function live(trx: Database) {
    return records(trx)
      .innerJoin('private_call_owners as p', 'p.id', 'c.remote_owner_id')
      .innerJoin('room_rings as r', 'r.id', 'o.call_id')
      .innerJoin('rooms as room', 'room.id', 'o.room_id')
      .innerJoin('livekit_gate_credentials as gate', (j) =>
        j.on((eb) => eb('gate.id', '=', sql<string>`${eb.ref('c.id')}::text`))
      )
      .innerJoin('livekit_gate_credentials as local_gate', (j) =>
        j.on((eb) => eb('local_gate.id', '=', sql<string>`${eb.ref('o.id')}::text`))
      )
      .innerJoin('livekit_gate_credentials as remote_gate', (j) =>
        j.on((eb) => eb('remote_gate.id', '=', sql<string>`${eb.ref('p.id')}::text`))
      )
      .innerJoin('livekit_gate_principal_epochs as local_epoch', (j) =>
        j
          .onRef('local_epoch.room_id', '=', 'o.room_id')
          .on('local_epoch.principal_type', '=', 'account')
          .onRef('local_epoch.principal_id', '=', 'o.account_id')
      )
      .innerJoin('livekit_gate_principal_epochs as remote_epoch', (j) =>
        j
          .onRef('remote_epoch.room_id', '=', 'p.room_id')
          .on('remote_epoch.principal_type', '=', 'account')
          .onRef('remote_epoch.principal_id', '=', 'p.account_id')
      )
      .where('room.kind', '=', 'call')
      .where('room.deleted_at', 'is', null)
      .where('r.purpose', '=', 'voice-call')
      .where('r.call_phase', '!=', 'closed')
      .where('r.private_owner_fresh', '=', true)
      .where('r.private_caller_browser_peer_id', 'is', null)
      .where('r.private_recipient_browser_peer_id', 'is', null)
      .whereRef('r.room_id', '=', 'o.room_id')
      .whereRef('p.call_id', '=', 'o.call_id')
      .whereRef('p.room_id', '=', 'o.room_id')
      .whereRef('o.remote_peer_id', '=', 'p.peer_id')
      .whereRef('p.remote_peer_id', '=', 'o.peer_id')
      .where((eb) =>
        eb.or([
          eb.and([
            eb('o.account_id', '=', eb.ref('r.caller_user_id')),
            eb('p.account_id', '=', eb.ref('r.recipient_user_id'))
          ]),
          eb.and([
            eb('p.account_id', '=', eb.ref('r.caller_user_id')),
            eb('o.account_id', '=', eb.ref('r.recipient_user_id'))
          ])
        ])
      )
      .where('o.mixed_compatible', '=', true)
      .where('p.mixed_compatible', '=', true)
      .where('o.phase', '=', 'active')
      .where('p.phase', '=', 'active')
      .where('c.phase', 'in', ['ready', 'granting', 'active'])
      .where('c.expires_at', '>', sql<Date>`clock_timestamp()`)
      .where('gate.revoked_at', 'is', null)
      .where('gate.expires_at', '>', sql<Date>`clock_timestamp()`)
      .where('local_gate.revoked_at', 'is', null)
      .where('remote_gate.revoked_at', 'is', null)
      .whereRef('local_epoch.epoch', '=', 'o.principal_epoch')
      .whereRef('remote_epoch.epoch', '=', 'p.principal_epoch')
      .where((eb) =>
        eb.not(
          eb.exists(
            eb
              .selectFrom('room_server_mutes as m')
              .select('m.room_id')
              .whereRef('m.room_id', '=', 'o.room_id')
              .where('m.principal_type', '=', 'account')
              .where('m.principal_id', 'in', [eb.ref('o.account_id'), eb.ref('p.account_id')])
          )
        )
      );
  }

  const byId = (id: string) => records(db).where('c.id', '=', id).executeTakeFirst();
  const forOwner = (id: string) =>
    records(db)
      .where((eb) => eb.or([eb('c.owner_id', '=', id), eb('c.remote_owner_id', '=', id)]))
      .where('c.phase', '!=', 'retired')
      .execute();
  const eligible = (row: PrivateCallMediaLease) =>
    callGateAllows(db, { room: row.room_id, cid: row.id, pEpoch: row.principal_epoch, pId: row.account_id });

  function begin(
    owner: PrivateCallOwner,
    remote: PrivateCallOwner,
    operationId: string,
    sources: NativeVoiceMediaSource[]
  ) {
    return db.transaction().execute(async (trx) => {
      // Parent retirement updates one of these rows before scanning for dependants.
      // Lock in ID order so two opposite-side reservations cannot deadlock.
      const parents = await trx
        .selectFrom('private_call_owners')
        .select('id')
        .where('id', 'in', [owner.id, remote.id])
        .where('phase', '=', 'active')
        .where('mixed_compatible', '=', true)
        .orderBy('id')
        .forUpdate()
        .execute();
      if (parents.length !== 2) return null;
      const old = await records(trx)
        .where('c.owner_id', '=', owner.id)
        .where('c.operation_id', '=', operationId)
        .executeTakeFirst();
      if (old)
        return old.phase !== 'retiring' &&
          old.phase !== 'retired' &&
          old.remote_owner_id === remote.id &&
          old.sources.join() === sources.join() &&
          +old.bootstrap_expires_at > Date.now()
          ? old
          : null;
      const now = new Date();
      const expiresAt = new Date(+now + 60_000);
      const row = await trx
        .insertInto('private_call_media_leases')
        .values({
          id: randomUUID(),
          owner_id: owner.id,
          remote_owner_id: remote.id,
          operation_id: operationId,
          sources,
          phase: 'preparing',
          issued_at: now,
          bootstrap_expires_at: expiresAt,
          expires_at: expiresAt
        })
        .onConflict((c) => c.doNothing())
        .returning('id')
        .executeTakeFirst();
      return row ? records(trx).where('c.id', '=', row.id).executeTakeFirst() : null;
    });
  }

  function prepare(row: PrivateCallMediaLease, hash: string) {
    return db.transaction().execute(async (trx) => {
      await lockPrincipal(trx, row.room_id, { principalType: 'account', principalId: row.account_id });
      await trx
        .selectFrom('rooms')
        .select('id')
        .where('id', '=', row.room_id)
        .forNoKeyUpdate()
        .executeTakeFirstOrThrow();
      const child = await trx
        .selectFrom('private_call_media_leases')
        .select('phase')
        .where('id', '=', row.id)
        .where('bootstrap_expires_at', '>', sql<Date>`clock_timestamp()`)
        .forUpdate()
        .executeTakeFirst();
      if (!child) return false;
      if (child.phase === 'preparing') {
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
        await trx.updateTable('private_call_media_leases').set({ phase: 'ready' }).where('id', '=', row.id).execute();
      }
      return Boolean(
        await live(trx).where('c.id', '=', row.id).where('gate.credential_hash', '=', hash).executeTakeFirst()
      );
    });
  }

  function bound(claims: GateClaims) {
    return live(db)
      .where('c.id', '=', claims.cid)
      .where('o.id', '=', claims.mediaOwner ?? '')
      .where('p.id', '=', claims.remoteOwner ?? '')
      .where('o.call_id', '=', claims.privateCall ?? '')
      .where('o.peer_id', '=', claims.peer)
      .where('o.remote_peer_id', '=', claims.remotePeer ?? '')
      .where('o.room_id', '=', claims.room)
      .where('o.account_id', '=', claims.pId)
      .where('o.principal_epoch', '=', claims.pEpoch)
      .where('c.sources', '=', sql<string[]>`${sql.val([...(claims.mediaSources ?? [])])}::text[]`);
  }
  const valid = (claims: GateClaims) =>
    claims.call === true &&
    claims.pType === 'account' &&
    isUuid(claims.privateCall) &&
    isUuid(claims.cid) &&
    isUuid(claims.mediaOwner) &&
    isUuid(claims.remoteOwner) &&
    Array.isArray(claims.mediaSources);
  const forward = (claims: GateClaims) =>
    bound(claims)
      .where('c.phase', '=', 'ready')
      .where('c.forwarded_at', 'is', null)
      .where('c.bootstrap_expires_at', '>', sql<Date>`clock_timestamp()`);
  const allowsForward = async (claims: GateClaims) =>
    valid(claims) && Boolean(await forward(claims).executeTakeFirst());
  async function consumeForward(claims: GateClaims) {
    if (!valid(claims) || !(await callGateAllows(db, claims))) return false;
    return Boolean(
      await db
        .updateTable('private_call_media_leases')
        .set({ forwarded_at: sql`clock_timestamp()` })
        .where('id', 'in', forward(claims).clearSelect().select('c.id'))
        .where('phase', '=', 'ready')
        .where('forwarded_at', 'is', null)
        .returning('id')
        .executeTakeFirst()
    );
  }
  async function window(claims: GateClaims) {
    if (!valid(claims) || !(await callGateAllows(db, claims))) return null;
    const row = await bound(claims).executeTakeFirst();
    return row && { deadline: +row.expires_at, expiresAt: +row.expires_at };
  }
  async function recover(room: string, identities: string[]) {
    if (!identities.length) return [];
    const rows = await live(db)
      .select('gate.peer_id as identity')
      .where('o.room_id', '=', room)
      .where('gate.peer_id', 'in', identities)
      .where('c.forwarded_at', 'is not', null)
      .execute();
    const results = await Promise.all(
      rows.map(async (row) =>
        (await eligible(row))
          ? { id: row.id, identity: row.identity, deadline: +row.expires_at, expiresAt: +row.expires_at }
          : null
      )
    );
    return results.filter((row) => row !== null);
  }

  async function grant(row: PrivateCallMediaLease, sid: string, finish: boolean) {
    if (!(await eligible(row))) return false;
    return Boolean(
      await db
        .updateTable('private_call_media_leases')
        .set({ phase: finish ? 'active' : 'granting', participant_sid: sid })
        .where('id', '=', row.id)
        .where('phase', '=', finish ? 'granting' : 'ready')
        .where('forwarded_at', 'is not', null)
        .$if(finish, (q) => q.where('participant_sid', '=', sid))
        .where('id', 'in', live(db).clearSelect().select('c.id'))
        .returning('id')
        .executeTakeFirst()
    );
  }
  async function renew(row: PrivateCallMediaLease) {
    if (!(await eligible(row))) return null;
    return db.transaction().execute(async (trx) => {
      const expiresAt = new Date(Date.now() + 60_000);
      const child = await trx
        .updateTable('private_call_media_leases')
        .set({ expires_at: expiresAt })
        .where('id', '=', row.id)
        .where('phase', '=', 'active')
        .where('id', 'in', live(trx).clearSelect().select('c.id'))
        .returning('id')
        .executeTakeFirst();
      if (!child) return null;
      await trx
        .updateTable('livekit_gate_credentials')
        .set({ expires_at: expiresAt })
        .where('id', '=', row.id)
        .where('revoked_at', 'is', null)
        .execute();
      return expiresAt;
    });
  }
  async function retire(row: PrivateCallMediaLease) {
    await db.transaction().execute(async (trx) => {
      await trx
        .updateTable('private_call_media_leases')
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
      .updateTable('private_call_media_leases')
      .set({ phase: 'retired' })
      .where('id', '=', id)
      .where('phase', '=', 'retiring')
      .execute();
  const pending = () => records(db).where('c.phase', '!=', 'retired').execute();
  const activeMapping = async (owner: string, remoteOwner: string) => {
    const row = await live(db)
      .where('c.owner_id', '=', owner)
      .where('c.remote_owner_id', '=', remoteOwner)
      .where('c.phase', '=', 'active')
      .executeTakeFirst();
    return row && (await eligible(row)) ? row : null;
  };
  const isLive = async (row: PrivateCallMediaLease) =>
    Boolean(await live(db).where('c.id', '=', row.id).executeTakeFirst()) && (await eligible(row));

  return {
    byId,
    forOwner,
    begin,
    prepare,
    allowsForward,
    consumeForward,
    window,
    recover,
    grant,
    renew,
    retire,
    confirmed,
    pending,
    isLive,
    activeMapping
  };
}
