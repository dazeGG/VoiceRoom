import { createHash, randomUUID } from 'node:crypto';
import type {
  NativeVoiceAdmission,
  NativeVoiceAdmissionBody,
  NativeVoiceOwnerRequest,
  NativeVoiceOwnerLeaseRequest,
  NativeVoiceOwnerRawVideoRequest,
  NativeVoiceOwnerAdmission,
  NativeVoiceOwnerAcknowledgement,
  NativeVoiceOwnerStatus,
  NativeVoiceOwnerStatusRequest,
  NativeVoicePreference,
  NativeVoiceRenewal,
  NativeVoiceRenewalBody,
  NativeVoiceStage
} from '@voiceroom/shared/contracts/admission';
import type { NativeVoiceCompanions, NativeVoiceOwners, RoomSnapshot } from '@voiceroom/shared/contracts/realtime';
import { isReservedPeerId, nativeVoiceIdentity, nativeVoiceOwnerIdentity } from '@voiceroom/shared/validation';
import { TrackSource, type ParticipantInfo } from 'livekit-server-sdk';
import type { Logger } from 'pino';
import { tokensMatch } from '../../platform/crypto/tokens-match.ts';
import type { AdmissionPeer } from './admission.service.ts';
import type { LiveKitCredentialProvider } from './livekit-credential-provider.ts';
import type { RoomMediaAssignment } from './livekit-config.ts';
import {
  leaseMediaIdentity,
  nativeVoiceMedia,
  type NativeVoiceLease,
  type NativeVoiceRepository
} from './native-voice.repository.ts';
import { createNativeVoiceMediaService, type MediaAdmin } from './native-voice-media.service.ts';
import type { VoiceOwner } from './native-voice-owner.repository.ts';

const LEASE_MS = 60_000;
const SWEEP_MS = 1_000;
// Losing the API heartbeat fails closed at the gate even before restart cleanup.
const HEARTBEAT_MS = 5_000;
const COMPANIONS_PER_ACCOUNT = 2;
// A renderer can report its fallback on the first poll or leave after revocation.
export const NATIVE_VOICE_REPORT_GRACE_MS = 60_000;
export type NativeVoiceAttempt = { retiredAt?: number };

type Decision<T> =
  | { status: 'issued'; admission: T }
  | { status: 'off' | 'ineligible' | 'wrong_room' | 'stale' | 'banned' | 'capacity' | 'unavailable' };
type Caller = { accountId: string; authSessionHash: string; ip: string };
type RawVideoSource = 'camera' | 'screen_share';
type LiveLease = NativeVoiceLease & {
  authSessionHash: string;
  sliding: boolean;
  livekitRoom: string;
  attempt: NativeVoiceAttempt;
  policyRevoked?: true;
  rawVideo?: readonly RawVideoSource[];
  rawVideoBusy?: boolean;
};

function owns(
  peer: AdmissionPeer | null,
  body: Pick<NativeVoiceAdmissionBody, 'generation' | 'sessionToken'>,
  { accountId, authSessionHash }: Caller
) {
  return (
    peer?.desktop === true &&
    peer.accountUserId === accountId &&
    peer.transportId === body.generation &&
    tokensMatch(peer.authSessionHash, authSessionHash) &&
    tokensMatch(peer.sessionToken, body.sessionToken)
  );
}

export function createNativeVoiceService(deps: {
  policy(): { stage: NativeVoiceStage; accounts: ReadonlySet<string>; cap: number; defaultPercent: number };
  repository(): NativeVoiceRepository | null;
  provider(): Pick<LiveKitCredentialProvider, 'issueAdmission' | 'ownerBootstrap' | 'refreshCompanionToken'> | null;
  rosterPeer(roomId: string, peerId: string): AdmissionPeer | null;
  mainRoom(roomId: string): Promise<boolean>;
  banned(roomId: string, accountId: string, ip: string): Promise<unknown>;
  roomName(roomId: string): string;
  removeParticipant(roomId: string, identity: string, media: RoomMediaAssignment): Promise<void>;
  mixed?: MediaAdmin & { provider(): Pick<LiveKitCredentialProvider, 'mixedBootstrap'> | null };
  rawVideo?: {
    enabled(): boolean;
    compatible(roomId: string): boolean;
    set(
      roomId: string,
      identity: string,
      media: RoomMediaAssignment,
      leaseId: string,
      sid: string,
      sources: readonly RawVideoSource[]
    ): Promise<void>;
  };
  owner?: {
    enabled(): boolean;
    compatible(roomId: string): boolean;
    participant(roomId: string, identity: string, media: RoomMediaAssignment): Promise<ParticipantInfo>;
    grant(roomId: string, identity: string, media: RoomMediaAssignment): Promise<ParticipantInfo>;
    retire(roomId: string, identity: string, media: RoomMediaAssignment): Promise<void>;
    publish(roomId: string, mapping: NativeVoiceOwners): void;
  };
  publish(roomId: string, mapping: NativeVoiceCompanions): void;
  noteIssued?(roomId: string, peerId: string, generation: string, attempt: NativeVoiceAttempt): void;
  publishRevocation?(roomId: string, peerId: string, generation: string): void;
  logger(): Pick<Logger, 'error'>;
  recordFailure(): void;
}) {
  const mixed = createNativeVoiceMediaService({
    admin: deps.mixed,
    repo: () => deps.repository(),
    provider: () => deps.mixed?.provider() ?? null,
    owns: (request, caller) => owns(deps.rosterPeer(request.roomId, request.peerId), request, caller),
    allowed: (request, caller) => Boolean(ownerAllowed({ ...request, version: 2 }, caller)),
    rawVideoActive: (id) => {
      const owner = live.get(id);
      return !!owner && (!!owner.rawVideoBusy || !!owner.rawVideo?.length);
    },
    ownerEligible,
    banned: (room, account, ip) => deps.banned(room, account, ip),
    publish: publishOwners,
    participant: async (room, id, media) => {
      if (!deps.owner) throw new Error('Voice owner lookup unavailable');
      return deps.owner.participant(room, id, media);
    },
    cutoff: async (room, id, media) => {
      if (!deps.owner) throw new Error('Voice owner cutoff unavailable');
      await deps.owner.retire(room, id, media);
    }
  });
  const issuing = new Set<string>();
  const cleaning = new Map<string, Promise<void>>();
  const live = new Map<string, LiveLease>();
  let slots = 0;
  let timer: ReturnType<typeof setInterval> | undefined;
  let running: Promise<void> | undefined;
  let mediaSweep: Promise<void> | undefined;
  let stopping = false;

  function inDefaultCohort(account: string, defaultPercent: number): boolean {
    const bucket = createHash('sha256').update(account).digest().readUInt32BE() % 100;
    return bucket < defaultPercent;
  }

  function accountCapability(account: string): { defaultEnabled: boolean } {
    const { stage, accounts, cap, defaultPercent } = deps.policy();
    return {
      defaultEnabled:
        !stopping &&
        cap > 0 &&
        stage === 'receive' &&
        (accounts.has(account) || inDefaultCohort(account, defaultPercent))
    };
  }

  const stageFor = (account: string, peer: AdmissionPeer | null): NativeVoiceStage => {
    const { stage, accounts, cap, defaultPercent } = deps.policy();
    if (stopping || cap <= 0 || stage === 'off') return 'off';
    if (accounts.has(account)) return stage;
    const preference: NativeVoicePreference = peer?.nativeVoicePreference ?? 'default';
    if (stage === 'internal-join' || !peer?.nativeVoiceReceive || preference === 'off') return 'off';
    if (preference === 'on') return stage;
    return inDefaultCohort(account, defaultPercent) ? stage : 'off';
  };

  function capability(roomId: string, peerId: string): RoomSnapshot['nativeVoice'] {
    const peer = deps.rosterPeer(roomId, peerId);
    if (!peer?.desktop || !peer.accountUserId || !peer.authSessionHash) return undefined;
    return {
      version: 1,
      stage: stageFor(peer.accountUserId, peer),
      generation: peer.transportId,
      ...accountCapability(peer.accountUserId)
    };
  }

  function current(lease: LiveLease): boolean {
    const peer = deps.rosterPeer(lease.room_id, lease.peer_id);
    const stage = stageFor(lease.account_id, peer);
    return (
      !lease.policyRevoked &&
      (!lease.rawVideo?.length || rawVideoAllowed(lease.room_id, lease.peer_id, lease.rawVideo)) &&
      lease.expires_at.getTime() > Date.now() &&
      peer?.desktop === true &&
      (!lease.is_owner ||
        (peer.nativeVoiceOwnerV2 === true &&
          peer.nativeVoicePreference === 'on' &&
          deps.owner?.enabled() === true &&
          deps.owner.compatible(lease.room_id))) &&
      peer.accountUserId === lease.account_id &&
      peer.transportId === lease.generation &&
      tokensMatch(peer.authSessionHash, lease.authSessionHash) &&
      (lease.sliding ? stage === 'receive' : stage !== 'off')
    );
  }

  function mapping(roomId: string): NativeVoiceCompanions {
    const companions = [...live.values()]
      .filter(
        (lease) =>
          !lease.is_owner &&
          lease.room_id === roomId &&
          current(lease) &&
          (lease.valid_until?.getTime() ?? 0) > Date.now()
      )
      .map((lease) => ({ identity: nativeVoiceIdentity(lease.peer_id, lease.id), peerId: lease.peer_id }));
    return { version: 1, companions };
  }

  async function retire(repo: NativeVoiceRepository, lease: NativeVoiceLease): Promise<void> {
    const { id, room_id: roomId } = lease;
    const retired = await repo.retire(lease, new Date());
    const active = live.get(id);
    if (active) {
      active.attempt.retiredAt = Date.now();
      live.delete(id);
      deps.publish(roomId, mapping(roomId));
    }
    if (retired) {
      const media = nativeVoiceMedia(lease),
        identity = leaseMediaIdentity(lease);
      if (lease.is_owner) {
        if (!deps.owner) throw new Error('Voice owner cutoff is unavailable');
        await deps.owner.retire(roomId, identity, media);
        await mixed.drainParent(id);
        await repo.owners.confirmRetired(id);
        await publishOwners(roomId);
      } else await deps.removeParticipant(roomId, identity, media);
    }
  }

  function report(error: unknown): void {
    deps.recordFailure();
    deps.logger().error({ evt: 'native_voice.cleanup_failed', err: error }, 'native voice cleanup failed');
  }

  function scheduleRetirement(repo: NativeVoiceRepository, lease: NativeVoiceLease): void {
    if (lease.retired_at || cleaning.has(lease.id)) return;
    const cleanup = retire(repo, lease)
      .catch(report)
      .finally(() => cleaning.delete(lease.id))
      .then(() => {});
    cleaning.set(lease.id, cleanup);
  }

  async function sweep(): Promise<void> {
    const repo = deps.repository();
    if (!repo) return;
    const rows = await repo.list();
    slots = rows.length;
    await Promise.all(
      rows
        .filter((lease) => !issuing.has(lease.id) && !cleaning.has(lease.id))
        .map((lease) => checkLease(repo, lease).catch(report))
    );
  }

  async function checkLease(repo: NativeVoiceRepository, lease: NativeVoiceLease): Promise<void> {
    const active = live.get(lease.id);
    const validUntil = new Date(Date.now() + HEARTBEAT_MS);
    if (active && current(active) && (await repo.extend(lease.id, validUntil)) && current(active)) {
      if (!active.valid_until || active.valid_until < validUntil) active.valid_until = validUntil;
      return;
    }
    scheduleRetirement(repo, lease);
  }

  function reconcile(): Promise<void> {
    // Removing a child on a slow SFU must not suspend the independent
    // five-second heartbeat for every microphone in the process.
    mediaSweep ??= mixed
      .sweep()
      .catch(report)
      .finally(() => {
        mediaSweep = undefined;
      });
    // Push policy revocation to the owning renderer even while the DB or SFU is blocked.
    for (const lease of live.values()) {
      if (!lease.sliding || lease.policyRevoked) continue;
      const peer = deps.rosterPeer(lease.room_id, lease.peer_id);
      if (peer?.transportId !== lease.generation) continue;
      if (stageFor(lease.account_id, peer) === 'receive' && peer.nativeVoicePreference !== 'off') continue;
      lease.policyRevoked = true;
      deps.publishRevocation?.(lease.room_id, lease.peer_id, lease.generation);
    }
    running ??= sweep()
      .catch(report)
      .finally(() => {
        running = undefined;
      });
    return running;
  }

  function start(): void {
    if (timer || !deps.repository()) return;
    stopping = false;
    void reconcile();
    timer = setInterval(() => void reconcile(), SWEEP_MS);
    timer.unref();
  }

  async function stop(): Promise<void> {
    stopping = true;
    clearInterval(timer);
    timer = undefined;
    await running;
    if (live.size || slots) await reconcile();
    await Promise.all(cleaning.values());
    await mediaSweep;
  }

  async function admit(body: NativeVoiceAdmissionBody, caller: Caller): Promise<Decision<NativeVoiceAdmission>> {
    const { accountId, authSessionHash, ip } = caller;
    const { roomId, peerId, generation } = body;
    if (deps.policy().stage === 'off' || stopping) return { status: 'off' };
    const roster = () => deps.rosterPeer(roomId, peerId);
    const stage = (peer: AdmissionPeer | null) => stageFor(accountId, peer?.accountUserId === accountId ? peer : null);
    const initialStage = stage(roster());
    if (initialStage === 'off' || isReservedPeerId(peerId)) return { status: 'ineligible' };
    if (!(await deps.mainRoom(roomId))) return { status: 'wrong_room' };
    if (!owns(roster(), body, caller)) return { status: 'stale' };
    if (await deps.banned(roomId, accountId, ip)) return { status: 'banned' };
    const repo = deps.repository();
    const provider = deps.provider();
    if (!repo || !provider) return { status: 'unavailable' };

    const id = randomUUID();
    const sliding = initialStage === 'receive';
    const expiresAt = Date.now() + LEASE_MS;
    const reservation = {
      id,
      room_id: roomId,
      peer_id: peerId,
      generation,
      account_id: accountId,
      expires_at: new Date(expiresAt)
    };
    const eligible = () => {
      const peer = roster();
      return owns(peer, body, caller) && stage(peer) === initialStage && Date.now() < expiresAt;
    };
    if (!eligible()) return { status: 'stale' };
    issuing.add(id);
    let lease: NativeVoiceLease | null = null;
    let issued = false;
    try {
      lease = await repo.reserve(reservation, deps.policy().cap, COMPANIONS_PER_ACCOUNT);
      if (!lease) return { status: 'capacity' };
      slots += 1;
      if (!eligible()) return { status: 'stale' };
      const result = await provider.issueAdmission({
        roomId,
        livekitRoom: deps.roomName(roomId),
        peerId,
        principal: { principalType: 'account', principalId: accountId },
        companion: { id, expiresAt, sliding },
        companionMedia: nativeVoiceMedia(lease)
      });
      if (result.status !== 'issued') return { status: 'unavailable' };
      if (await deps.banned(roomId, accountId, ip)) return { status: 'banned' };
      if (!eligible() || !(await deps.mainRoom(roomId)) || !eligible()) return { status: 'stale' };
      const validUntil = new Date(Date.now() + HEARTBEAT_MS);
      await repo.activate(id, validUntil);
      if (!eligible()) return { status: 'stale' };
      const { room, token, ttlSeconds, url } = result.admission;
      const attempt: NativeVoiceAttempt = {};
      live.set(id, { ...lease, authSessionHash, sliding, livekitRoom: room, attempt, valid_until: validUntil });
      deps.publish(roomId, mapping(roomId));
      if (!eligible()) return { status: 'stale' };
      issued = true;
      deps.noteIssued?.(roomId, peerId, generation, attempt);
      return {
        status: 'issued',
        admission: {
          ok: true,
          version: 1,
          identity: nativeVoiceIdentity(peerId, id),
          generation,
          ...(sliding && { leaseId: id }),
          expiresAt,
          room,
          token,
          ttlSeconds,
          url
        }
      };
    } finally {
      if (lease && !issued) scheduleRetirement(repo, lease);
      issuing.delete(id);
    }
  }

  async function renew(body: NativeVoiceRenewalBody, caller: Caller): Promise<Decision<NativeVoiceRenewal>> {
    const { roomId, peerId, generation, leaseId } = body;
    const { accountId, authSessionHash, ip } = caller;
    if (deps.policy().stage !== 'receive' || stopping) return { status: 'off' };
    const lease = live.get(leaseId);
    if (
      !lease?.sliding ||
      lease.is_owner ||
      lease.room_id !== roomId ||
      lease.peer_id !== peerId ||
      lease.generation !== generation ||
      lease.account_id !== accountId ||
      !tokensMatch(lease.authSessionHash, authSessionHash)
    )
      return { status: 'stale' };

    const roster = () => deps.rosterPeer(roomId, peerId);
    const eligible = (peer: AdmissionPeer | null) =>
      peer?.nativeVoicePreference !== 'off' && stageFor(accountId, peer) === 'receive';
    if (!owns(roster(), body, caller)) return { status: 'stale' };
    if (!eligible(roster())) return { status: 'ineligible' };
    if (!(await deps.mainRoom(roomId))) return { status: 'wrong_room' };
    if (await deps.banned(roomId, accountId, ip)) return { status: 'banned' };
    const repo = deps.repository();
    const provider = deps.provider();
    if (!repo || !provider) return { status: 'unavailable' };
    const token = await provider.refreshCompanionToken({
      roomId,
      livekitRoom: lease.livekitRoom,
      peerId,
      id: leaseId
    });
    if (!token) return { status: 'unavailable' };

    const stillOwned = () => {
      const peer = roster();
      return (
        live.get(leaseId) === lease &&
        !lease.policyRevoked &&
        !cleaning.has(leaseId) &&
        owns(peer, body, caller) &&
        eligible(peer)
      );
    };
    if (!stillOwned()) return { status: 'stale' };
    const now = Date.now();
    const validUntil = new Date(now + HEARTBEAT_MS);
    const expiresAt = await repo.renew(leaseId, new Date(now + LEASE_MS), validUntil);
    if (!expiresAt) return { status: 'stale' };
    if (!stillOwned()) {
      scheduleRetirement(repo, lease);
      return { status: 'stale' };
    }
    if (lease.expires_at < expiresAt) lease.expires_at = expiresAt;
    if (!lease.valid_until || lease.valid_until < validUntil) lease.valid_until = validUntil;
    return { status: 'issued', admission: { ok: true, version: 1, leaseId, expiresAt: expiresAt.getTime(), token } };
  }

  function ownerAllowed(request: NativeVoiceOwnerStatusRequest, caller: Caller) {
    const policy = deps.policy();
    const peer = deps.rosterPeer(request.roomId, request.peerId);
    return (
      !stopping &&
      deps.owner?.enabled() &&
      deps.owner.compatible(request.roomId) &&
      policy.stage === 'receive' &&
      policy.cap > 0 &&
      peer?.nativeVoiceOwnerV2 === true &&
      peer.nativeVoicePreference === 'on' &&
      !isReservedPeerId(request.peerId) &&
      owns(peer, request, caller)
    );
  }
  async function ownerStatus(
    request: NativeVoiceOwnerStatusRequest,
    caller: Caller
  ): Promise<Decision<NativeVoiceOwnerStatus>> {
    const current = () =>
      !isReservedPeerId(request.peerId) && owns(deps.rosterPeer(request.roomId, request.peerId), request, caller);
    if (!current() || (await deps.banned(request.roomId, caller.accountId, caller.ip))) return { status: 'ineligible' };
    const repo = deps.repository();
    if (!repo) return { status: 'unavailable' };
    const row = await repo.owners.latest(request.roomId, request.peerId, caller.accountId);
    if (!current()) return { status: 'stale' };
    if (!row)
      return { status: 'issued', admission: { ok: true, version: 2, leaseId: null, operationId: null, phase: 'none' } };
    const phase = row.phase;
    if (
      phase !== 'preparing' &&
      phase !== 'ready' &&
      phase !== 'granting' &&
      phase !== 'active' &&
      phase !== 'retiring' &&
      phase !== 'retired'
    )
      return { status: 'unavailable' };
    return {
      status: 'issued',
      admission: { ok: true, version: 2, leaseId: row.id, operationId: row.operation_id, phase }
    };
  }
  const ownerMapping = async (roomId: string) => deps.repository()?.owners.mapping(roomId);
  async function ownerEligible(roomId: string, peerId: string) {
    const peer = deps.rosterPeer(roomId, peerId);
    const policy = deps.policy();
    if (
      stopping ||
      !deps.owner?.enabled() ||
      !peer?.desktop ||
      !peer.accountUserId ||
      !peer.authSessionHash ||
      !peer.nativeVoiceOwnerV2 ||
      peer.nativeVoicePreference !== 'on' ||
      policy.stage !== 'receive' ||
      policy.cap <= 0 ||
      !deps.owner.compatible(roomId)
    )
      return false;
    return (await deps.repository()?.owners.eligible(roomId, peerId)) === true;
  }
  async function publishOwners(roomId: string) {
    const result = await ownerMapping(roomId);
    if (result) deps.owner?.publish(roomId, result);
  }
  async function stopOwner(repo: NativeVoiceRepository, owner: VoiceOwner) {
    if (owner.phase === 'retired') return;
    await repo.owners.retireOwner(owner);
    const active = live.get(owner.id);
    if (active) active.attempt.retiredAt = Date.now();
    live.delete(owner.id);
    await publishOwners(owner.room_id);
    const identity = nativeVoiceOwnerIdentity(owner.peer_id, owner.id);
    if (!deps.owner) throw new Error('Voice owner cutoff is unavailable');
    await deps.owner.retire(owner.room_id, identity, nativeVoiceMedia(owner));
    await mixed.drainParent(owner.id);
    await repo.owners.confirmRetired(owner.id);
  }
  async function drainOwnerRoom(
    roomId: string,
    expected?: Parameters<NativeVoiceRepository['owners']['startLegacy']>[1]
  ) {
    const repo = deps.repository();
    if (!repo?.owners) return false;
    const draining = await repo.owners.startLegacy(roomId, expected);
    if (draining === 'stale') return false;
    if (!draining) return true;
    await publishOwners(roomId);
    await Promise.all(draining.owners.map((owner) => stopOwner(repo, owner)));
    if (!expected) await repo.owners.finishLegacy(roomId, draining.revision);
    return true;
  }
  async function requireLegacyRoom(roomId: string) {
    await drainOwnerRoom(roomId);
  }
  async function downgradeOwner(
    request: NativeVoiceOwnerLeaseRequest,
    caller: Caller
  ): Promise<Decision<NativeVoiceOwnerAcknowledgement>> {
    const repo = deps.repository();
    const peer = () => deps.rosterPeer(request.roomId, request.peerId);
    if (!repo || !owns(peer(), request, caller) || (await deps.banned(request.roomId, caller.accountId, caller.ip)))
      return { status: 'ineligible' };
    const drained = await drainOwnerRoom(request.roomId, {
      id: request.leaseId,
      peerId: request.peerId,
      accountId: caller.accountId,
      current: () => owns(peer(), request, caller)
    });
    if (!drained) return { status: 'stale' };
    return { status: 'issued', admission: { ok: true, version: 2, leaseId: request.leaseId, expiresAt: Date.now() } };
  }
  async function allowCanonical(roomId: string, peerId: string, accountId: string | null, current: () => boolean) {
    if (!deps.owner?.enabled()) {
      await requireLegacyRoom(roomId);
      return;
    }
    if (!accountId) return;
    // A cold client may have lost its lease before the feature was disabled.
    // A replacement realtime transport can also recover an orphaned owner.
    const repo = deps.repository();
    if (!repo?.owners) return;
    const head = await repo.owners.latest(roomId, peerId, accountId, true);
    if (!head || !current()) return;
    if (head.generation === deps.rosterPeer(roomId, peerId)?.transportId && (await ownerEligible(roomId, peerId)))
      return;
    await drainOwnerRoom(roomId, { id: head.id, peerId, accountId, current });
  }
  async function retireOwnerPeer(roomId: string, peerId: string) {
    const repo = deps.repository();
    if (!repo?.owners) return;
    const owners = await repo.owners.forPeer(roomId, peerId);
    await Promise.all(owners.map((owner) => stopOwner(repo, owner)));
  }
  async function admitOwner(
    request: NativeVoiceOwnerRequest,
    caller: Caller
  ): Promise<Decision<NativeVoiceOwnerAdmission>> {
    if (!ownerAllowed(request, caller)) return { status: 'ineligible' };
    if (!(await deps.mainRoom(request.roomId))) return { status: 'wrong_room' };
    if (await deps.banned(request.roomId, caller.accountId, caller.ip)) return { status: 'banned' };
    const repo = deps.repository(),
      provider = deps.provider();
    if (!repo || !provider || !ownerAllowed(request, caller)) return { status: 'unavailable' };
    const owner = await repo.owners.begin(request, caller.accountId, deps.policy().cap);
    if (!owner) return { status: 'stale' };
    issuing.add(owner.id);
    try {
      if (owner.previous_id) {
        const previous = await repo.owners.byId(owner.previous_id);
        if (!previous) return { status: 'stale' };
        await stopOwner(repo, previous);
      }
      if (!ownerAllowed(request, caller)) return { status: 'stale' };
      const admission = await provider.ownerBootstrap({
        roomId: owner.room_id,
        peerId: owner.peer_id,
        accountId: caller.accountId,
        leaseId: owner.id,
        issuedAt: owner.issued_at,
        expiresAt: owner.bootstrap_expires_at,
        media: nativeVoiceMedia(owner),
        epoch: owner.principal_epoch
      });
      const mixedCompatible =
        deps.rosterPeer(owner.room_id, owner.peer_id)?.nativeVoiceMixedV1 === true &&
        deps.mixed?.compatible(owner.room_id) === true;
      if (!(await repo.owners.prepare(owner, admission.gateCredentialHash, mixedCompatible)))
        return { status: 'stale' };
      const lease = await repo.owners.lease(owner.id);
      if (!lease || lease.retired_at || +lease.expires_at <= Date.now() || !ownerAllowed(request, caller))
        return { status: 'stale' };
      const attempt: NativeVoiceAttempt = {};
      live.set(owner.id, {
        ...lease,
        authSessionHash: caller.authSessionHash,
        sliding: true,
        livekitRoom: admission.room,
        attempt
      });
      // The seat's polls may now report the native attempt, as a companion's do.
      deps.noteIssued?.(owner.room_id, owner.peer_id, owner.generation, attempt);
      return {
        status: 'issued',
        admission: {
          ok: true,
          version: 2,
          leaseId: owner.id,
          identity: nativeVoiceOwnerIdentity(owner.peer_id, owner.id),
          generation: owner.generation,
          operationId: owner.operation_id,
          expiresAt: +lease.expires_at,
          room: admission.room,
          token: admission.token,
          ttlSeconds: admission.ttlSeconds,
          url: admission.url
        }
      };
    } finally {
      issuing.delete(owner.id);
    }
  }
  async function useOwner(
    request: NativeVoiceOwnerLeaseRequest,
    caller: Caller,
    activate: boolean
  ): Promise<Decision<NativeVoiceOwnerAcknowledgement>> {
    const repo = deps.repository(),
      admin = deps.owner;
    if (!repo || !admin || !ownerAllowed(request, caller)) return { status: 'ineligible' };
    if (await deps.banned(request.roomId, caller.accountId, caller.ip)) return { status: 'banned' };
    const owner = await repo.owners.byId(request.leaseId);
    const lease = live.get(request.leaseId);
    if (
      !owner ||
      !lease?.is_owner ||
      !current(lease) ||
      owner.room_id !== request.roomId ||
      owner.peer_id !== request.peerId ||
      owner.account_id !== caller.accountId ||
      owner.generation !== request.generation ||
      !tokensMatch(caller.authSessionHash, lease.authSessionHash)
    )
      return { status: 'stale' };
    if (activate && owner.phase !== 'active') {
      if (!['ready', 'granting'].includes(owner.phase) || !owner.forwarded_at) return { status: 'stale' };
      const identity = nativeVoiceOwnerIdentity(owner.peer_id, owner.id),
        media = nativeVoiceMedia(owner);
      let member = await admin.participant(owner.room_id, identity, media);
      if (
        !member.sid ||
        member.identity !== identity ||
        member.attributes['vr.owner.lease'] !== owner.id ||
        !ownerAllowed(request, caller)
      )
        return { status: 'stale' };
      if (owner.phase === 'ready') {
        if (member.permission?.canPublish !== false || !(await repo.owners.claimGrant(owner, member.sid)))
          return { status: 'stale' };
        member = await admin.grant(owner.room_id, identity, media);
      }
      const permission = member.permission;
      if (
        member.identity !== identity ||
        permission?.canPublish !== true ||
        permission.canPublishData ||
        permission.canPublishSources.length !== 1 ||
        permission.canPublishSources[0] !== TrackSource.MICROPHONE ||
        !ownerAllowed(request, caller) ||
        !(await repo.owners.finishGrant(owner, member.sid))
      )
        return { status: 'stale' };
      await publishOwners(owner.room_id);
    } else if (!['ready', 'granting', 'active'].includes(owner.phase)) return { status: 'stale' };
    const now = Date.now();
    const expiry = await repo.renew(owner.id, new Date(now + LEASE_MS), new Date(now + HEARTBEAT_MS));
    if (!expiry || !ownerAllowed(request, caller) || !current(lease)) return { status: 'stale' };
    lease.expires_at = expiry;
    return { status: 'issued', admission: { ok: true, version: 2, leaseId: owner.id, expiresAt: +expiry } };
  }
  function rawVideoAllowed(roomId: string, peerId: string, sources: readonly RawVideoSource[]): boolean {
    return (
      deps.rawVideo?.enabled() === true &&
      deps.rawVideo.compatible(roomId) &&
      deps.mixed?.enabled() === true &&
      deps.mixed.authorized(roomId, peerId, sources)
    );
  }
  async function requireRawVideoCompatibility(roomId: string): Promise<void> {
    const repo = deps.repository();
    if (!repo) return;
    const publishers = await repo.owners.rawVideoPublishers(roomId);
    await Promise.all(publishers.map((owner) => stopOwner(repo, owner)));
  }
  async function setOwnerRawVideo(
    request: NativeVoiceOwnerRawVideoRequest,
    caller: Caller
  ): Promise<Decision<NativeVoiceOwnerAcknowledgement>> {
    const raw = deps.rawVideo;
    const repo = deps.repository();
    const { roomId, peerId, leaseId } = request;
    if (!raw?.enabled() || !repo || !ownerAllowed(request, caller)) return { status: 'ineligible' };
    if (await deps.banned(roomId, caller.accountId, caller.ip)) return { status: 'banned' };
    const owner = await repo.owners.byId(leaseId);
    const lease = live.get(leaseId);
    const stillCurrent = () =>
      !!lease && live.get(leaseId) === lease && current(lease) && ownerAllowed(request, caller);
    if (
      !lease?.is_owner ||
      !owner ||
      owner.phase !== 'active' ||
      owner.target !== 'native' ||
      !owner.participant_sid ||
      owner.room_id !== roomId ||
      owner.peer_id !== peerId ||
      owner.generation !== request.generation ||
      owner.account_id !== caller.accountId ||
      !stillCurrent()
    )
      return { status: 'stale' };
    if (lease.rawVideoBusy) return { status: 'capacity' };
    const sources: RawVideoSource[] = [];
    if (request.camera) sources.push('camera');
    if (request.screen) sources.push('screen_share');
    if (sources.length > 1) return { status: 'capacity' };
    if (sources.length && !rawVideoAllowed(roomId, peerId, sources)) return { status: 'capacity' };
    const ack = (): Decision<NativeVoiceOwnerAcknowledgement> => ({
      status: 'issued',
      admission: { ok: true, version: 2, leaseId, expiresAt: +lease.expires_at }
    });
    if (sources.length === (lease.rawVideo?.length ?? 0) && sources.every((source) => lease.rawVideo?.includes(source)))
      return ack();
    lease.rawVideoBusy = true;
    try {
      if (sources.length && (await repo.media.forOwner(leaseId)).some((child) => child.sources.length > 0))
        return { status: 'capacity' };
      if (!stillCurrent()) return { status: 'stale' };
      // Persist the intended source before the SFU update so a lost response,
      // interrupted API or incompatible join can fence the grant durably.
      if (sources.length) {
        if (!(await repo.owners.setRawVideo(owner, sources))) return { status: 'stale' };
        if (!stillCurrent() || !rawVideoAllowed(roomId, peerId, sources)) {
          await stopOwner(repo, owner);
          return { status: 'stale' };
        }
      }
      await raw.set(
        roomId,
        nativeVoiceOwnerIdentity(peerId, leaseId),
        nativeVoiceMedia(owner),
        leaseId,
        owner.participant_sid,
        sources
      );
      if (
        !stillCurrent() ||
        (sources.length && !rawVideoAllowed(roomId, peerId, sources)) ||
        (!sources.length && !(await repo.owners.setRawVideo(owner, sources))) ||
        !stillCurrent()
      ) {
        await stopOwner(repo, owner);
        return { status: 'stale' };
      }
      lease.rawVideo = sources;
      await publishOwners(roomId);
      return ack();
    } catch (error) {
      // The update may have reached the SFU even when its response was lost.
      // Retire this identity before allowing the renderer to fall back.
      await stopOwner(repo, owner).catch(report);
      report(error);
      return { status: 'unavailable' };
    } finally {
      lease.rawVideoBusy = false;
    }
  }
  return {
    setOwnerRawVideo,
    mixedEligible: mixed.mixedEligible,
    requireMixedCompatibility: async (roomId: string) => {
      await requireRawVideoCompatibility(roomId);
      await mixed.requireMixedCompatibility(roomId);
    },
    requireRawVideoCompatibility,
    admitMedia: mixed.admit,
    useMedia: mixed.use,
    requireLegacyRoom,
    retireOwnerPeer,
    allowCanonical,
    ownerMapping,
    ownerEligible,
    admitOwner,
    useOwner,
    ownerStatus,
    downgradeOwner,
    admit,
    renew,
    capability,
    accountCapability,
    mapping,
    start,
    stop,
    rosterChanged: () => {
      if (live.size) void reconcile();
    },
    slotCount: () => slots
  };
}

export type NativeVoiceService = ReturnType<typeof createNativeVoiceService>;
