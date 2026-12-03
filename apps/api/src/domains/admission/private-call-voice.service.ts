import { TrackSource, type ParticipantInfo } from 'livekit-server-sdk';
import { DomainError } from '../../platform/http/domain-error.ts';
import { tokensMatch } from '../../platform/crypto/tokens-match.ts';
import { isNativeVoiceParticipantAbsent } from './livekit-admin.ts';
import type { LiveKitAdmission } from './livekit-credential-provider.ts';
import type { CredentialBoundaryService } from './credential-boundary.service.ts';
import { createPrivateCallMedia } from './private-call-media.service.ts';
import type {
  createPrivateCallOwnerRepository,
  PrivateCallOwner,
  PrivateOwnerSeat
} from './private-call-owner.repository.ts';

function unavailable(): never {
  throw new DomainError('livekit_gate_unavailable', 409, 'Private call media transition pending');
}
function matches(row: PrivateCallOwner, seat: PrivateOwnerSeat, generation: string) {
  return (
    row.id.replaceAll('-', '') === generation &&
    row.room_id === seat.roomId &&
    row.account_id === seat.accountId &&
    row.peer_id === seat.peerId
  );
}
export function createPrivateCallVoice(deps: {
  repo(): ReturnType<typeof createPrivateCallOwnerRepository> | null;
  enabled(account: string): boolean;
  current(seat: PrivateOwnerSeat): boolean;
  sign(
    this: void,
    input: Parameters<CredentialBoundaryService['signPrivateCallCredential']>[0]
  ): Promise<LiveKitAdmission & { gateCredentialHash: string }>;
  participant(this: void, room: string, peer: string): Promise<ParticipantInfo>;
  grant(room: string, peer: string): Promise<ParticipantInfo>;
  remove(this: void, room: string, peer: string): Promise<void>;
  media?: Pick<Parameters<typeof createPrivateCallMedia>[0], 'repo' | 'grant'> & { enabled(): boolean };
}) {
  const repository = () => deps.repo() ?? unavailable();
  const mixedAllowed = (local: PrivateCallOwner, remote: PrivateCallOwner) =>
    Boolean(deps.media?.enabled()) &&
    [local, remote].every(
      (owner) =>
        owner.phase === 'active' &&
        owner.mixed_compatible &&
        deps.enabled(owner.account_id) &&
        deps.current(originalSeat(owner))
    ) &&
    local.call_id === remote.call_id &&
    local.room_id === remote.room_id &&
    local.peer_id === remote.remote_peer_id &&
    local.remote_peer_id === remote.peer_id;
  async function connected(owner: PrivateCallOwner) {
    try {
      const peer = await deps.participant(owner.room_id, owner.peer_id);
      return (
        peer.sid === owner.participant_sid &&
        peer.attributes['vr.private.call'] === owner.call_id &&
        peer.attributes['vr.private.peer'] === owner.remote_peer_id &&
        peer.attributes['vr.private.generation'] === owner.id.replaceAll('-', '')
      );
    } catch (error) {
      if (isNativeVoiceParticipantAbsent(error)) return false;
      throw error;
    }
  }
  const media =
    deps.media &&
    createPrivateCallMedia({
      repo: deps.media.repo,
      grant: deps.media.grant,
      sign: deps.sign,
      participant: deps.participant,
      remove: deps.remove,
      allowed: mixedAllowed,
      owner: (id) => repository().ownerById(id),
      async owners(seat, generation, tolerateMissingPeer) {
        const repo = repository();
        const [local, remote] = await Promise.all([
          repo.owner(seat.callId, seat.accountId),
          repo.peerOwner(seat.callId, seat.remotePeerId)
        ]);
        if (
          !local ||
          !matches(local, seat, generation) ||
          local.transport_id !== seat.transportId ||
          !tokensMatch(local.session_hash, seat.sessionHash) ||
          !tokensMatch(local.seat_proof_hash, seat.seatProofHash)
        )
          return null;
        if (remote && mixedAllowed(local, remote)) {
          if (tolerateMissingPeer || (await Promise.all([connected(local), connected(remote)])).every(Boolean))
            return { local, remote };
          return null;
        }
        if (tolerateMissingPeer) return null;
        if (
          !deps.media?.enabled() ||
          !local.mixed_compatible ||
          local.remote_peer_id !== seat.remotePeerId ||
          (remote &&
            (!remote.mixed_compatible ||
              !deps.enabled(remote.account_id) ||
              ['retiring', 'retired', 'rotated'].includes(remote.phase))) ||
          (!remote && (await repo.canonicalSeat(seat.roomId, seat.remotePeerId)))
        ) {
          throw new DomainError('private_media_ineligible', 409, 'Encrypted browser media is available for this call');
        }
        return null;
      }
    });
  async function bootstrap(seat: PrivateOwnerSeat, operationId: string, mixedCompatible = false) {
    const repo = repository();
    const enabled = deps.enabled(seat.accountId);
    const row = enabled && deps.current(seat) ? await repo.begin(seat, operationId, mixedCompatible) : null;
    if (!row) {
      const recorded = await repo.owner(seat.callId, seat.accountId);
      if (!recorded || recorded.account_id !== seat.accountId || recorded.phase === 'rotated') {
        throw new DomainError(
          enabled ? 'native_voice_ineligible' : 'native_voice_off',
          403,
          'Ordinary encrypted browser admission is available'
        );
      }
      return unavailable();
    }
    if (!deps.current(seat)) return unavailable();
    const grant = await deps.sign({
      ...seat,
      leaseId: row.id,
      epoch: row.principal_epoch,
      issuedAt: row.issued_at,
      expiresAt: row.expires_at
    });
    if (!(await repo.prepare(row, grant.gateCredentialHash)) || !deps.current(seat)) return unavailable();
    return {
      ok: true as const,
      callId: seat.callId,
      roomId: seat.roomId,
      identity: seat.peerId,
      peer: seat.remotePeerId,
      generation: row.id.replaceAll('-', ''),
      room: grant.room,
      token: grant.token,
      url: grant.url,
      ttlSeconds: grant.ttlSeconds
    };
  }
  async function activate(seat: PrivateOwnerSeat, generation: string) {
    if (!deps.enabled(seat.accountId) || !deps.current(seat)) return unavailable();
    const repo = repository(),
      row = await repo.owner(seat.callId, seat.accountId);
    if (
      !row ||
      !matches(row, seat, generation) ||
      row.remote_peer_id !== seat.remotePeerId ||
      row.transport_id !== seat.transportId ||
      !tokensMatch(row.session_hash, seat.sessionHash) ||
      !row.forwarded_at
    )
      return unavailable();
    let member: ParticipantInfo;
    try {
      member = await deps.participant(seat.roomId, seat.peerId);
    } catch (err) {
      if (isNativeVoiceParticipantAbsent(err)) return unavailable();
      throw err;
    }
    const valid = (m: ParticipantInfo) =>
      m.identity === row.peer_id &&
      m.sid &&
      m.attributes['vr.private.call'] === row.call_id &&
      m.attributes['vr.private.generation'] === generation &&
      m.attributes['vr.private.peer'] === row.remote_peer_id;
    if (!valid(member) || !deps.current(seat)) return unavailable();
    if (row.phase === 'ready') {
      if (member.permission?.canPublish !== false || !(await repo.claimGrant(row, member.sid))) return unavailable();
      member = await deps.grant(seat.roomId, seat.peerId);
    }
    const p = member.permission;
    if (
      !valid(member) ||
      !p?.canPublish ||
      p.canPublishData ||
      !p.canSubscribe ||
      !p.canUpdateMetadata ||
      p.canPublishSources.length !== 1 ||
      p.canPublishSources[0] !== TrackSource.MICROPHONE ||
      !deps.current(seat) ||
      !(await repo.finishGrant(row, member.sid))
    )
      return unavailable();
    return { ok: true as const };
  }
  async function cutoff(row: PrivateCallOwner) {
    const repo = repository();
    await repo.retire(row);
    await media?.drain(row.id);
    await deps.remove(row.room_id, row.peer_id);
    await repo.confirmRetired(row.id);
  }
  async function rotate(seat: PrivateOwnerSeat, generation: string) {
    const repo = repository(),
      row = await repo.owner(seat.callId, seat.accountId);
    if (!row || !matches(row, seat, generation)) return unavailable();
    if (row.phase !== 'rotated') {
      await cutoff(row);
      if (!(await repo.rotate(row))) return unavailable();
    }
    return row.browser_peer_id;
  }
  function originalSeat(row: PrivateCallOwner): PrivateOwnerSeat {
    return {
      callId: row.call_id,
      roomId: row.room_id,
      peerId: row.peer_id,
      remotePeerId: row.remote_peer_id,
      accountId: row.account_id,
      sessionHash: row.session_hash,
      transportId: row.transport_id,
      seatProofHash: row.seat_proof_hash
    };
  }
  async function recoverSeat(callId: string, accountId: string, currentPeerId: string) {
    const row = await repository().owner(callId, accountId);
    if (!row || row.account_id !== accountId || row.peer_id !== currentPeerId) return null;
    const seat = originalSeat(row);
    if (
      row.phase !== 'retired' &&
      row.phase !== 'retiring' &&
      row.phase !== 'rotated' &&
      deps.enabled(accountId) &&
      deps.current(seat)
    )
      return null;
    await rotate(seat, row.id.replaceAll('-', ''));
    return row;
  }
  let sweeping: Promise<void> | undefined;
  async function sweep() {
    const repo = deps.repo();
    if (!repo) return;
    const failures: unknown[] = [];
    for (const row of await repo.pending()) {
      if (
        row.phase === 'retiring' ||
        !deps.enabled(row.account_id) ||
        !deps.current(originalSeat(row)) ||
        (row.phase !== 'active' && +row.expires_at <= Date.now())
      ) {
        try {
          await cutoff(row);
        } catch (error) {
          failures.push(error);
        }
      }
    }
    try {
      await media?.sweep();
    } catch (error) {
      failures.push(error);
    }
    if (failures.length) throw new AggregateError(failures, 'Private call retirement remains pending');
  }
  function reconcile() {
    sweeping ??= sweep().finally(() => {
      sweeping = undefined;
    });
    return sweeping;
  }
  return {
    bootstrap,
    activate,
    rotate,
    reconcile,
    recoverSeat,
    media,
    lookup: (callId: string, accountId: string) => repository().owner(callId, accountId)
  };
}
