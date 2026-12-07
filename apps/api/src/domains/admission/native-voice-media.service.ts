import { TrackSource, type ParticipantInfo } from 'livekit-server-sdk';
import type {
  NativeVoiceMediaSource,
  NativeVoiceMediaLeaseRequest,
  NativeVoiceMediaRequest,
  NativeVoiceMediaAcknowledgement,
  NativeVoiceMediaAdmission
} from '@voiceroom/shared/contracts/admission';
import { nativeVoiceMediaIdentity } from '@voiceroom/shared/validation';
import { nativeVoiceMedia, type NativeVoiceRepository } from './native-voice.repository.ts';
import { orderedMediaSources, type MediaLease } from './native-voice-media.repository.ts';
import type { LiveKitCredentialProvider } from './livekit-credential-provider.ts';
import type { RoomMediaAssignment } from './livekit-config.ts';

type Caller = { accountId: string; authSessionHash: string; ip: string };
type Seat = NativeVoiceMediaLeaseRequest | NativeVoiceMediaRequest;
type Decision<T> =
  | { status: 'issued'; admission: T }
  | { status: 'off' | 'ineligible' | 'stale' | 'unavailable' | 'capacity' | 'banned' };
export type MediaAdmin = {
  enabled(): boolean;
  compatible(room: string): boolean;
  authorized(room: string, peer: string, sources: readonly NativeVoiceMediaSource[]): boolean;
  grant(
    room: string,
    peer: string,
    media: RoomMediaAssignment,
    ownerId: string,
    leaseId: string,
    sid: string,
    sources: readonly NativeVoiceMediaSource[]
  ): Promise<ParticipantInfo>;
};
export function createNativeVoiceMediaService(deps: {
  admin?: MediaAdmin | undefined;
  repo(): NativeVoiceRepository | null;
  provider(): Pick<LiveKitCredentialProvider, 'mixedBootstrap'> | null;
  owns(request: Seat, caller: Caller): boolean;
  allowed(request: Seat, caller: Caller): boolean;
  rawVideoActive?(ownerId: string): boolean;
  ownerEligible(room: string, peer: string): Promise<boolean>;
  banned(room: string, account: string, ip: string): Promise<unknown>;
  participant(room: string, identity: string, media: RoomMediaAssignment): Promise<ParticipantInfo>;
  cutoff(room: string, identity: string, media: RoomMediaAssignment): Promise<void>;
  publish(room: string): Promise<void>;
}) {
  const eligible = (request: Seat, caller: Caller) =>
    Boolean(deps.admin?.enabled() && deps.admin.compatible(request.roomId) && deps.allowed(request, caller));
  const identity = (row: MediaLease) => nativeVoiceMediaIdentity(row.peer_id, row.id);
  async function stop(row: MediaLease) {
    const repo = deps.repo();
    if (!repo) throw new Error('Voice media repository unavailable');
    if (row.phase === 'retired') return;
    await repo.media.retire(row);
    await deps.publish(row.room_id);
    await deps.cutoff(row.room_id, identity(row), nativeVoiceMedia(row));
    await repo.media.confirmed(row.id);
  }
  async function drainParent(id: string) {
    const repo = deps.repo();
    if (repo?.media) for (const child of await repo.media.forOwner(id)) await stop(child);
  }
  async function sweep() {
    const repo = deps.repo();
    if (repo?.media) await Promise.all((await repo.media.stale(!deps.admin?.enabled())).map(stop));
  }
  async function requireMixedCompatibility(room: string) {
    const repo = deps.repo();
    if (!repo) throw new Error('Voice media cutoff unavailable');
    await Promise.all((await repo.media.disable(room)).map(stop));
  }
  async function mixedEligible(room: string, peer: string) {
    if (!deps.admin?.enabled() || !deps.admin.compatible(room) || !(await deps.ownerEligible(room, peer))) return false;
    return (await deps.repo()?.media.eligible(room)) === true;
  }
  async function admit(request: NativeVoiceMediaRequest, caller: Caller): Promise<Decision<NativeVoiceMediaAdmission>> {
    if (!deps.admin?.enabled()) return { status: 'off' };
    if (!eligible(request, caller)) return { status: 'ineligible' };
    if (request.sources.length && deps.rawVideoActive?.(request.leaseId)) return { status: 'capacity' };
    if (await deps.banned(request.roomId, caller.accountId, caller.ip)) return { status: 'banned' };
    if (!deps.admin.authorized(request.roomId, request.peerId, request.sources)) return { status: 'capacity' };
    const repo = deps.repo(),
      provider = deps.provider();
    if (!repo || !provider) return { status: 'unavailable' };
    const row = await repo.media.begin(request, caller.accountId);
    if (!row) return { status: 'stale' };
    const sources = orderedMediaSources(request.sources);
    const grant = await provider.mixedBootstrap({
      roomId: row.room_id,
      peerId: row.peer_id,
      accountId: row.account_id,
      leaseId: row.id,
      ownerId: row.owner_id,
      issuedAt: row.issued_at,
      expiresAt: row.bootstrap_expires_at,
      media: nativeVoiceMedia(row),
      epoch: row.principal_epoch,
      sources
    });
    if (
      !eligible(request, caller) ||
      (sources.length && deps.rawVideoActive?.(request.leaseId)) ||
      !(await repo.media.prepare(row, grant.gateCredentialHash))
    )
      return { status: 'stale' };
    return {
      status: 'issued',
      admission: {
        ok: true,
        version: 1,
        ownerLeaseId: row.owner_id,
        mediaLeaseId: row.id,
        expiresAt: +row.expires_at,
        identity: identity(row),
        room: grant.room,
        url: grant.url,
        token: grant.token,
        sources
      }
    };
  }
  async function use(
    action: 'activate' | 'renew' | 'retire',
    request: NativeVoiceMediaLeaseRequest,
    caller: Caller
  ): Promise<Decision<NativeVoiceMediaAcknowledgement>> {
    const repo = deps.repo();
    if (!repo) return { status: 'unavailable' };
    if (!deps.owns(request, caller)) return { status: 'stale' };
    const row = await repo.media.byId(request.mediaLeaseId);
    if (
      !row ||
      row.room_id !== request.roomId ||
      row.owner_id !== request.leaseId ||
      row.account_id !== caller.accountId ||
      row.peer_id !== request.peerId ||
      row.generation !== request.generation
    )
      return { status: 'stale' };
    const ack = (expiry: number): Decision<NativeVoiceMediaAcknowledgement> => ({
      status: 'issued',
      admission: { ok: true, version: 1, ownerLeaseId: row.owner_id, mediaLeaseId: row.id, expiresAt: expiry }
    });
    if (action === 'retire') {
      await stop(row);
      return ack(Date.now());
    }
    const admin = deps.admin;
    if (!admin || !eligible(request, caller)) return { status: 'stale' };
    if (await deps.banned(request.roomId, caller.accountId, caller.ip)) return { status: 'banned' };
    const sources = orderedMediaSources(row.sources);
    if (sources.length !== row.sources.length) return { status: 'stale' };
    if (sources.length && deps.rawVideoActive?.(request.leaseId)) return { status: 'capacity' };
    if (!admin.authorized(row.room_id, row.peer_id, sources)) {
      await stop(row);
      return { status: 'capacity' };
    }
    if (action === 'activate' && row.phase !== 'active') {
      if (!['ready', 'granting'].includes(row.phase) || !row.forwarded_at) return { status: 'stale' };
      const media = nativeVoiceMedia(row);
      let p = await deps.participant(row.room_id, identity(row), media);
      if (
        !p.sid ||
        p.identity !== identity(row) ||
        p.attributes['vr.media.lease'] !== row.id ||
        p.attributes['vr.media.owner'] !== row.owner_id ||
        !eligible(request, caller)
      )
        return { status: 'stale' };
      if (row.phase === 'ready') {
        if (p.permission?.canPublish !== false || !(await repo.media.grant(row, p.sid, false)))
          return { status: 'stale' };
        if (sources.length)
          p = await admin.grant(row.room_id, row.peer_id, media, row.owner_id, row.id, p.sid, sources);
      }
      const expected = sources.map(
        (s) =>
          ({
            camera: TrackSource.CAMERA,
            screen_share: TrackSource.SCREEN_SHARE,
            screen_share_audio: TrackSource.SCREEN_SHARE_AUDIO
          })[s]
      );
      const canPublish = sources.length > 0;
      const rights = p.permission;
      if (
        !rights ||
        rights.canPublish !== canPublish ||
        rights.canPublishData ||
        rights.canUpdateMetadata ||
        !rights.canSubscribe ||
        rights.canPublishSources.length !== expected.length ||
        !expected.every((s) => rights.canPublishSources.includes(s)) ||
        !eligible(request, caller) ||
        !(await repo.media.grant(row, p.sid, true))
      )
        return { status: 'stale' };
      await deps.publish(row.room_id);
    }
    if (!eligible(request, caller)) return { status: 'stale' };
    const expiry = await repo.media.renew(row);
    return expiry ? ack(+expiry) : { status: 'stale' };
  }
  return { admit, use, drainParent, sweep, requireMixedCompatibility, mixedEligible };
}
