import { TrackSource, type ParticipantInfo } from 'livekit-server-sdk';
import type { NativeVoiceMediaSource } from '@voiceroom/shared/contracts/admission';
import type {
  PrivateCallMediaAdmission,
  PrivateCallMediaLeaseRequest,
  PrivateCallMediaMapping,
  PrivateCallMediaRequest
} from '@voiceroom/shared/contracts/rings';
import { nativeVoiceMediaIdentity } from '@voiceroom/shared/validation';
import { DomainError } from '../../platform/http/domain-error.ts';
import type { CredentialBoundaryService } from './credential-boundary.service.ts';
import { isNativeVoiceParticipantAbsent } from './livekit-admin.ts';
import type { LiveKitAdmission } from './livekit-credential-provider.ts';
import { orderedMediaSources } from './native-voice-media.repository.ts';
import type { createPrivateCallMediaRepository, PrivateCallMediaLease } from './private-call-media.repository.ts';
import type { PrivateCallOwner, PrivateOwnerSeat } from './private-call-owner.repository.ts';

type Pair = { local: PrivateCallOwner; remote: PrivateCallOwner };
const generation = (id: string) => id.replaceAll('-', '');
const identity = (row: PrivateCallMediaLease) => nativeVoiceMediaIdentity(row.peer_id, row.id);
const trackSource = {
  camera: TrackSource.CAMERA,
  screen_share: TrackSource.SCREEN_SHARE,
  screen_share_audio: TrackSource.SCREEN_SHARE_AUDIO
};
function stale(): never {
  throw new DomainError('private_media_stale', 409, 'Private call media lease is no longer available');
}
function pending(): never {
  throw new DomainError('private_media_pending', 409, 'Private call media transition pending');
}
export function createPrivateCallMedia(deps: {
  repo(): ReturnType<typeof createPrivateCallMediaRepository> | null;
  owners(seat: PrivateOwnerSeat, ownerGeneration: string, tolerateMissingPeer?: boolean): Promise<Pair | null>;
  allowed(local: PrivateCallOwner, remote: PrivateCallOwner): boolean;
  owner(id: string): Promise<PrivateCallOwner | undefined>;
  sign(
    input: Parameters<CredentialBoundaryService['signPrivateCallCredential']>[0]
  ): Promise<LiveKitAdmission & { gateCredentialHash: string }>;
  participant(room: string, identity: string): Promise<ParticipantInfo>;
  grant(row: PrivateCallMediaLease, sid: string, sources: NativeVoiceMediaSource[]): Promise<ParticipantInfo>;
  remove(room: string, identity: string): Promise<void>;
}) {
  const repository = () => deps.repo() ?? stale();
  async function stop(row: PrivateCallMediaLease) {
    if (row.phase === 'retired') return;
    const repo = repository();
    await repo.retire(row);
    await deps.remove(row.room_id, identity(row));
    await repo.confirmed(row.id);
  }
  async function drain(parentId: string) {
    const repo = repository();
    await Promise.all((await repo.forOwner(parentId)).map(stop));
  }
  async function lookupPair(seat: PrivateOwnerSeat, ownerGeneration: string) {
    const pair = await deps.owners(seat, ownerGeneration);
    if (!pair) return pending();
    return pair;
  }
  async function admit(seat: PrivateOwnerSeat, body: PrivateCallMediaRequest): Promise<PrivateCallMediaAdmission> {
    const { local, remote } = await lookupPair(seat, body.generation);
    const sources = orderedMediaSources(body.sources);
    if (
      sources.length !== body.sources.length ||
      (sources.includes('screen_share_audio') && !sources.includes('screen_share'))
    )
      throw new DomainError('private_media_sources', 400, 'Invalid private call media sources');
    const repo = repository();
    const row = await repo.begin(local, remote, body.operationId, sources);
    if (!row) return stale();
    const grant = await deps.sign({
      ...seat,
      leaseId: row.id,
      epoch: row.principal_epoch,
      issuedAt: row.issued_at,
      expiresAt: row.bootstrap_expires_at,
      mixed: { localOwner: local.id, remoteOwner: remote.id, sources }
    });
    if (
      !deps.allowed(local, remote) ||
      !(await repo.prepare(row, grant.gateCredentialHash)) ||
      !(await repo.isLive(row))
    )
      return stale();
    return {
      ok: true,
      version: 1,
      ownerLeaseId: local.id,
      mediaLeaseId: row.id,
      expiresAt: +row.expires_at,
      identity: identity(row),
      room: grant.room,
      url: grant.url,
      token: grant.token,
      sources,
      localPeer: row.peer_id,
      remotePeer: row.remote_peer_id,
      remoteGeneration: generation(remote.id)
    };
  }
  async function use(
    action: 'activate' | 'renew' | 'retire',
    seat: PrivateOwnerSeat,
    body: PrivateCallMediaLeaseRequest
  ) {
    const repo = repository();
    const row = await repo.byId(body.mediaLeaseId);
    if (
      !row ||
      row.call_id !== seat.callId ||
      row.room_id !== seat.roomId ||
      row.account_id !== seat.accountId ||
      row.peer_id !== seat.peerId ||
      generation(row.owner_id) !== body.generation
    )
      return stale();
    const ack = (expiresAt: number) => ({
      ok: true as const,
      version: 1 as const,
      ownerLeaseId: row.owner_id,
      mediaLeaseId: row.id,
      expiresAt
    });
    if (action === 'retire') {
      await stop(row);
      return ack(Date.now());
    }
    const { local, remote } = await lookupPair(seat, body.generation);
    if (row.owner_id !== local.id || row.remote_owner_id !== remote.id || !(await repo.isLive(row))) return stale();
    if (action === 'activate' && row.phase !== 'active') {
      if (!row.forwarded_at || !['ready', 'granting'].includes(row.phase)) return pending();
      const sources = orderedMediaSources(row.sources);
      const expected = sources.map((source) => trackSource[source]);
      const bound = (p: ParticipantInfo) =>
        p.sid &&
        p.identity === identity(row) &&
        p.attributes['vr.media.lease'] === row.id &&
        p.attributes['vr.media.owner'] === local.id &&
        p.attributes['vr.private.call'] === seat.callId &&
        p.attributes['vr.private.peer'] === seat.remotePeerId &&
        p.attributes['vr.private.remote-owner'] === remote.id;
      let p: ParticipantInfo;
      try {
        p = await deps.participant(row.room_id, identity(row));
      } catch (error) {
        if (isNativeVoiceParticipantAbsent(error)) return pending();
        throw error;
      }
      if (!bound(p) || !deps.allowed(local, remote)) return stale();
      if (row.phase === 'ready') {
        if (p.permission?.canPublish !== false || !(await repo.grant(row, p.sid, false))) return stale();
        if (sources.length) p = await deps.grant(row, p.sid, sources);
      }
      const rights = p.permission;
      if (
        !bound(p) ||
        !rights ||
        rights.canPublish !== Boolean(expected.length) ||
        rights.canPublishData ||
        rights.canUpdateMetadata ||
        !rights.canSubscribe ||
        rights.canPublishSources.length !== expected.length ||
        !expected.every((source) => rights.canPublishSources.includes(source)) ||
        !deps.allowed(local, remote) ||
        !(await repo.grant(row, p.sid, true))
      ) {
        // A concurrent parent cutoff may have invalidated the reservation during the SFU update.
        await stop(row);
        return stale();
      }
    }
    const expiry = await repo.renew(row);
    return expiry ? ack(+expiry) : stale();
  }
  async function mapping(seat: PrivateOwnerSeat, ownerGeneration: string): Promise<PrivateCallMediaMapping> {
    const pair = await deps.owners(seat, ownerGeneration, true);
    const row = pair && (await repository().activeMapping(pair.remote.id, pair.local.id));
    return {
      ok: true,
      remote:
        row && pair && deps.allowed(pair.local, pair.remote)
          ? {
              identity: identity(row),
              mediaLeaseId: row.id,
              sources: orderedMediaSources(row.sources),
              expiresAt: +row.expires_at,
              generation: generation(row.owner_id),
              remoteGeneration: generation(row.remote_owner_id)
            }
          : null
    };
  }
  async function sweep() {
    const repo = deps.repo();
    if (!repo) return;
    for (const row of await repo.pending()) {
      const [local, remote] = await Promise.all([deps.owner(row.owner_id), deps.owner(row.remote_owner_id)]);
      if (
        !local ||
        !remote ||
        !deps.allowed(local, remote) ||
        +row.expires_at <= Date.now() ||
        (row.phase !== 'preparing' && !(await repo.isLive(row)))
      )
        await stop(row);
    }
  }
  return { admit, use, mapping, drain, sweep };
}
