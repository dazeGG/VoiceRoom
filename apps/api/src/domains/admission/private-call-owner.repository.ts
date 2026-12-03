import { randomUUID } from 'node:crypto';
import { isUuid } from '@voiceroom/shared/validation';
import { sql, type Selectable } from 'kysely';
import type { Database } from '../../platform/db/kysely.ts';
import type { PrivateCallOwners } from '../../platform/db/schema.ts';
import { callGateAllows } from './call-gate.repository.ts';
import { lockPrincipal } from './gate-credential.repository.ts';
import type { GateClaims } from './gate-credential-signer.ts';

export type PrivateCallOwner = Selectable<PrivateCallOwners>;
export type PrivateOwnerSeat = {
  callId: string;
  roomId: string;
  peerId: string;
  remotePeerId: string;
  accountId: string;
  sessionHash: string;
  transportId: string;
  seatProofHash: string;
};
export function createPrivateCallOwnerRepository(db: Database) {
  function owner(callId: string, accountId: string) {
    return db
      .selectFrom('private_call_owners')
      .selectAll()
      .where('call_id', '=', callId)
      .where('account_id', '=', accountId)
      .executeTakeFirst();
  }
  function peerOwner(callId: string, peerId: string) {
    return db
      .selectFrom('private_call_owners')
      .selectAll()
      .where('call_id', '=', callId)
      .where('peer_id', '=', peerId)
      .executeTakeFirst();
  }
  const ownerById = (id: string) =>
    db.selectFrom('private_call_owners').selectAll().where('id', '=', id).executeTakeFirst();
  const canonicalSeat = (roomId: string, peerId: string) =>
    db
      .selectFrom('private_call_canonical_seats')
      .select('peer_id')
      .where('room_id', '=', roomId)
      .where('peer_id', '=', peerId)
      .executeTakeFirst();
  async function begin(s: PrivateOwnerSeat, operationId: string, mixedCompatible = false) {
    return db.transaction().execute(async (trx) => {
      await lockPrincipal(trx, s.roomId, { principalType: 'account', principalId: s.accountId });
      const room = await trx
        .selectFrom('rooms')
        .select('id')
        .where('id', '=', s.roomId)
        .where('kind', '=', 'call')
        .where('deleted_at', 'is', null)
        .forNoKeyUpdate()
        .executeTakeFirst();
      if (!room) return null;
      const call = await trx
        .selectFrom('room_rings')
        .selectAll()
        .where('id', '=', s.callId)
        .where('room_id', '=', s.roomId)
        .where('purpose', '=', 'voice-call')
        .where('call_phase', '!=', 'closed')
        .where('private_owner_fresh', '=', true)
        .forUpdate()
        .executeTakeFirst();
      if (!call || ![call.caller_user_id, call.recipient_user_id].includes(s.accountId)) return null;
      const caller = call.caller_user_id === s.accountId;
      const localBrowser = caller ? call.private_caller_browser_peer_id : call.private_recipient_browser_peer_id;
      const remoteBrowser = caller ? call.private_recipient_browser_peer_id : call.private_caller_browser_peer_id;
      if (localBrowser || (remoteBrowser && remoteBrowser !== s.remotePeerId)) return null;
      const existing = await trx
        .selectFrom('private_call_owners')
        .selectAll()
        .where('call_id', '=', s.callId)
        .where('account_id', '=', s.accountId)
        .executeTakeFirst();
      if (existing)
        return existing.operation_id === operationId &&
          existing.session_hash === s.sessionHash &&
          existing.transport_id === s.transportId &&
          existing.seat_proof_hash === s.seatProofHash &&
          existing.account_id === s.accountId &&
          existing.peer_id === s.peerId &&
          existing.remote_peer_id === s.remotePeerId &&
          existing.mixed_compatible === mixedCompatible &&
          existing.phase === 'ready' &&
          +existing.expires_at > Date.now()
          ? existing
          : null;
      const issued = await trx
        .selectFrom('private_call_canonical_seats')
        .select('peer_id')
        .where('room_id', '=', s.roomId)
        .where('peer_id', '=', s.peerId)
        .executeTakeFirst();
      if (issued) return null;
      const principal = { room_id: s.roomId, principal_type: 'account', principal_id: s.accountId };
      await trx
        .insertInto('livekit_gate_principal_epochs')
        .values({ ...principal, epoch: 0 })
        .onConflict((c) => c.doNothing())
        .execute();
      const epoch = await trx
        .selectFrom('livekit_gate_principal_epochs')
        .select('epoch')
        .where('room_id', '=', s.roomId)
        .where('principal_type', '=', 'account')
        .where('principal_id', '=', s.accountId)
        .forShare()
        .executeTakeFirstOrThrow();
      const now = new Date();
      return trx
        .insertInto('private_call_owners')
        .values({
          id: randomUUID(),
          call_id: s.callId,
          room_id: s.roomId,
          account_id: s.accountId,
          peer_id: s.peerId,
          remote_peer_id: s.remotePeerId,
          browser_peer_id: 'c-' + randomUUID().replaceAll('-', ''),
          session_hash: s.sessionHash,
          transport_id: s.transportId,
          seat_proof_hash: s.seatProofHash,
          operation_id: operationId,
          mixed_compatible: mixedCompatible,
          issued_at: now,
          expires_at: new Date(+now + 60_000),
          principal_epoch: epoch.epoch,
          phase: 'ready'
        })
        .returningAll()
        .executeTakeFirstOrThrow();
    });
  }
  async function prepare(row: PrivateCallOwner, hash: string) {
    return db.transaction().execute(async (trx) => {
      await lockPrincipal(trx, row.room_id, { principalType: 'account', principalId: row.account_id });
      // All canonical and private credential inserts take the room lock in this order.
      await trx
        .selectFrom('rooms')
        .select('id')
        .where('id', '=', row.room_id)
        .forNoKeyUpdate()
        .executeTakeFirstOrThrow();
      const pending = await trx
        .selectFrom('private_call_owners')
        .select('id')
        .where('id', '=', row.id)
        .where('phase', '=', 'ready')
        .where('expires_at', '>', sql<Date>`clock_timestamp()`)
        .forUpdate()
        .executeTakeFirst();
      if (!pending) return false;
      await trx
        .insertInto('livekit_gate_credentials')
        .values({
          id: row.id,
          room_id: row.room_id,
          peer_id: row.peer_id,
          principal_type: 'account',
          principal_id: row.account_id,
          principal_epoch: row.principal_epoch,
          credential_hash: hash,
          created_at: row.issued_at,
          expires_at: row.expires_at
        })
        .onConflict((c) => c.doNothing())
        .execute();
      return Boolean(
        await trx
          .selectFrom('livekit_gate_credentials')
          .select('id')
          .where('id', '=', row.id)
          .where('credential_hash', '=', hash)
          .where('revoked_at', 'is', null)
          .executeTakeFirst()
      );
    });
  }

  function authority() {
    return (
      db
        .selectFrom('private_call_owners as o')
        .innerJoin('room_rings as r', 'r.id', 'o.call_id')
        .innerJoin('rooms as room', 'room.id', 'o.room_id')
        .where('room.kind', '=', 'call')
        .where('room.deleted_at', 'is', null)
        .innerJoin('livekit_gate_credentials as c', (j) =>
          j.on((eb) => eb('c.id', '=', sql<string>`${eb.ref('o.id')}::text`))
        )
        .innerJoin('livekit_gate_principal_epochs as e', (j) =>
          j
            .onRef('e.room_id', '=', 'o.room_id')
            .on('e.principal_type', '=', 'account')
            .onRef('e.principal_id', '=', 'o.account_id')
        )
        .where('r.call_phase', '!=', 'closed')
        // The remote assignment may change after the HTTP seat check and before
        // the SFU round trip. A helper can never promote against its obsolete peer.
        .where(
          sql<boolean>`CASE WHEN r.caller_user_id=o.account_id THEN
        r.private_caller_browser_peer_id IS NULL AND (r.private_recipient_browser_peer_id IS NULL OR r.private_recipient_browser_peer_id=o.remote_peer_id)
        ELSE r.private_recipient_browser_peer_id IS NULL AND (r.private_caller_browser_peer_id IS NULL OR r.private_caller_browser_peer_id=o.remote_peer_id) END`
        )
        .whereRef('r.room_id', '=', 'o.room_id')
        .where('r.purpose', '=', 'voice-call')
        .whereRef('e.epoch', '=', 'o.principal_epoch')
        .where('c.revoked_at', 'is', null)
        .where('o.expires_at', '>', sql<Date>`clock_timestamp()`)
        .where((eb) =>
          eb.not(
            eb.exists(
              eb
                .selectFrom('room_server_mutes as m')
                .select('m.room_id')
                .whereRef('m.room_id', '=', 'o.room_id')
                .where('m.principal_type', '=', 'account')
                .whereRef('m.principal_id', '=', 'o.account_id')
            )
          )
        )
    );
  }
  function forward(claims: GateClaims) {
    return authority()
      .select('o.id')
      .where('o.id', '=', claims.cid)
      .where('o.room_id', '=', claims.room)
      .where('o.account_id', '=', claims.pId)
      .where('o.peer_id', '=', claims.peer)
      .where('o.remote_peer_id', '=', claims.remotePeer ?? '')
      .where('o.call_id', '=', claims.privateCall ?? '')
      .where('o.principal_epoch', '=', claims.pEpoch)
      .where('o.phase', '=', 'ready')
      .where('o.forwarded_at', 'is', null);
  }
  async function allowsForward(claims: GateClaims) {
    return (
      claims.call === true &&
      claims.pType === 'account' &&
      isUuid(claims.privateCall) &&
      isUuid(claims.cid) &&
      Boolean(await forward(claims).executeTakeFirst())
    );
  }
  async function consumeForward(claims: GateClaims) {
    if (claims.call !== true || claims.pType !== 'account' || !isUuid(claims.privateCall) || !isUuid(claims.cid))
      return false;
    return Boolean(
      await db
        .updateTable('private_call_owners')
        .set({ forwarded_at: sql`clock_timestamp()` })
        .where('id', 'in', forward(claims))
        .where('phase', '=', 'ready')
        .where('forwarded_at', 'is', null)
        .returning('id')
        .executeTakeFirst()
    );
  }
  const eligible = (row: PrivateCallOwner) =>
    callGateAllows(db, { room: row.room_id, cid: row.id, pEpoch: row.principal_epoch, pId: row.account_id });
  async function claimGrant(row: PrivateCallOwner, sid: string) {
    if (!(await eligible(row))) return false;
    return Boolean(
      await db
        .updateTable('private_call_owners')
        .set({ phase: 'granting', participant_sid: sid })
        .where('id', '=', row.id)
        .where('phase', '=', 'ready')
        .where('forwarded_at', 'is not', null)
        .where('id', 'in', authority().select('o.id').where('o.id', '=', row.id))
        .returning('id')
        .executeTakeFirst()
    );
  }
  async function finishGrant(row: PrivateCallOwner, sid: string) {
    if (!(await eligible(row))) return false;
    return Boolean(
      await db
        .updateTable('private_call_owners')
        .set({ phase: 'active' })
        .where('id', '=', row.id)
        .where('phase', 'in', ['granting', 'active'])
        .where('participant_sid', '=', sid)
        .where('id', 'in', authority().select('o.id').where('o.id', '=', row.id))
        .returning('id')
        .executeTakeFirst()
    );
  }
  async function retire(row: PrivateCallOwner) {
    await db.transaction().execute(async (trx) => {
      await trx
        .updateTable('private_call_owners')
        .set({ phase: 'retiring' })
        .where('id', '=', row.id)
        .where('phase', '!=', 'rotated')
        .execute();
      await trx
        .updateTable('livekit_gate_credentials')
        .set({ revoked_at: new Date() })
        .where('id', '=', row.id)
        .where('revoked_at', 'is', null)
        .execute();
    });
  }
  async function rotate(row: PrivateCallOwner) {
    return db.transaction().execute(async (trx) => {
      const ring = await trx
        .selectFrom('room_rings')
        .select(['caller_user_id', 'recipient_user_id'])
        .where('id', '=', row.call_id)
        .where('call_phase', '!=', 'closed')
        .forUpdate()
        .executeTakeFirst();
      if (!ring || ![ring.caller_user_id, ring.recipient_user_id].includes(row.account_id)) return false;
      const rotated = await trx
        .updateTable('private_call_owners')
        .set({ phase: 'rotated' })
        .where('id', '=', row.id)
        .where('phase', 'in', ['retired', 'rotated'])
        .returning('id')
        .executeTakeFirst();
      if (!rotated) return false;
      await trx
        .updateTable('room_rings')
        .set(
          ring.caller_user_id === row.account_id
            ? { private_caller_browser_peer_id: row.browser_peer_id }
            : { private_recipient_browser_peer_id: row.browser_peer_id }
        )
        .where('id', '=', row.call_id)
        .execute();
      return true;
    });
  }
  const pending = () =>
    db.selectFrom('private_call_owners').selectAll().where('phase', 'not in', ['retired', 'rotated']).execute();
  const confirmRetired = (id: string) =>
    db
      .updateTable('private_call_owners')
      .set({ phase: 'retired' })
      .where('id', '=', id)
      .where('phase', '=', 'retiring')
      .execute();
  return {
    owner,
    peerOwner,
    ownerById,
    canonicalSeat,
    begin,
    prepare,
    allowsForward,
    consumeForward,
    claimGrant,
    finishGrant,
    retire,
    rotate,
    pending,
    confirmRetired
  };
}
