// Taking a voice seat: the ordering of join requests (a later request from
// the same socket or for the same seat supersedes an earlier one), ban and
// capacity checks, reclaiming a reconnect lease, attaching the socket as the
// peer's transport, and the snapshot and roster events that follow.

import { resumeClock } from './call-clocks.ts';
import crypto from 'node:crypto';
import { resolveGuestAvatar } from '../domains/rooms/guest-avatar.policy.ts';
import { roomAllowsSurface } from '../domains/rooms/room-surface.policy.ts';
import type { PublicPeer } from '@voiceroom/shared/contracts/rooms';
import { DEFAULT_HAT_TIME_ZONE } from '@voiceroom/shared/contracts/hats';
import type { ErrorCode } from '@voiceroom/shared/contracts/errors';
import type { ClientCommands, PeerLeaveReason, RoomSnapshot } from '@voiceroom/shared/contracts/realtime';
import type { ServerEnvelope } from '@voiceroom/shared/realtime';
import { cleanGuestName, cleanName, isReservedPeerId, normalizeGuestId } from '@voiceroom/shared/validation';
import { metricsPerson, type MetricsPerson } from '../domains/admin/metrics-conversion.repository.ts';
import { avatarUrl } from '../lib/avatar-url.ts';
import { LOG_EVENTS } from '../lib/log-events.ts';
import type { SessionUser } from '../app/context.ts';
import type { ActiveBanRecord } from '../domains/moderation/active-ban.repository.ts';
import { buildServerEnvelope } from './envelope.ts';
import type { ReconnectLeases } from './reconnect-leases.ts';
import type { ConnectionRegistry, WsConnection } from './registry.ts';
import type { createRoomSummaries } from './room-summaries.ts';
import type { CallRoomStore, Peer, PresenceRoom, RuntimeLogger } from './runtime-types.ts';
import { rejoinedVoice } from './voice-track.ts';

/** What a join reads of the signed-in account taking the seat; null for a guest. */
export type JoinUser =
  | (Pick<SessionUser, 'id'> &
      Partial<Pick<SessionUser, 'displayName' | 'login' | 'avatarAccent' | 'avatarColorKey' | 'avatarKey' | 'hatWorn'>>)
  | null
  | undefined;
/** How a room.join ended; a refusal with a message also goes to the client as an error frame. */
export type JoinResult = { ok: true; reconnecting: boolean } | { ok: false; code: ErrorCode; message?: string };
// Refusals a join gives in more than one place.
const SESSION_TERMINATED = 'Peer session was terminated';
const INVALID_PEER_SESSION = 'Invalid peer session';
const CLEANUP_INCOMPLETE = 'Previous transport cleanup is incomplete';
type LeavePayload = { roomId: string; peerId: string; sessionToken?: string } | null;

export interface VoiceConversionCapture {
  attempt(person: MetricsPerson | null, roomId: string, at: Date): void;
  guestAdmission(guestId: string, at: Date): void;
}

export interface VoiceJoinDeps {
  presenceRooms: Map<string, PresenceRoom>;
  wsRegistry: ConnectionRegistry;
  getRoomStore: () => CallRoomStore;
  getRoom: (roomId: string) => Promise<PresenceRoom | null>;
  publicPeer: (peer: Peer, roomId: string) => PublicPeer;
  publishRoomEvent: (roomId: string, envelope: ServerEnvelope, exceptPeerId?: string) => void;
  closePeer: (roomId: string, peerId: string, transportId: string | undefined, reason: PeerLeaveReason) => void;
  avatarColorForPeerId: (peerId: unknown) => string;
  MAX_ROOM_PEERS: number;
  /** People in voice across every room; 0 leaves the server uncapped. */
  MAX_VOICE_PEERS?: number;
  tokensMatch: (expected: string | null | undefined, actual: string | null | undefined) => boolean;
  sessionAvatarColorKey: (user: JoinUser) => string;
  queueRoomOccupancyTransition: (roomId: string) => Promise<unknown>;
  findRoomBan: (roomId: string, userId: string | null | undefined, ip: string) => Promise<ActiveBanRecord | null>;
  logger: RuntimeLogger;
  leases: ReconnectLeases;
  summaries?: Pick<ReturnType<typeof createRoomSummaries>, 'invalidateRecipients' | 'schedule'> | undefined;
  buildRoomSnapshot: (roomId: string, mode: RoomSnapshot['mode'], scope?: 'call') => Promise<RoomSnapshot | null>;
  nativeVoiceCapability?: ((roomId: string, peerId: string) => RoomSnapshot['nativeVoice']) | undefined;
  nativeVoiceOwnerEligible?: ((roomId: string, peerId: string) => Promise<boolean>) | undefined;
  nativeVoiceMixedEligible?: ((roomId: string, peerId: string) => Promise<boolean>) | undefined;
  requireMixedCompatibility?: ((roomId: string) => Promise<void>) | undefined;
  requireRawVideoCompatibility?: ((roomId: string) => Promise<void>) | undefined;
  requireLegacyRoom?: ((roomId: string) => Promise<void>) | undefined;
  leaveVoiceRoom: (
    connection: WsConnection,
    payload: LeavePayload,
    options: { cancelPendingJoin?: boolean }
  ) => Promise<void>;
}

/** The New Year hats an admitted seat can earn: see domains/hats/hats.service.ts. */
export interface VoiceHatsCapture {
  joined(input: {
    joinerUserId: string | null;
    roomAccountUserIds: readonly string[];
    /** Everyone in the room after the join, guests included. */
    people: number;
    timeZone?: string | undefined;
  }): void;
}

export function createVoiceJoin(deps: VoiceJoinDeps, conversion?: VoiceConversionCapture, hats?: VoiceHatsCapture) {
  const {
    presenceRooms,
    wsRegistry,
    getRoomStore,
    getRoom,
    publicPeer,
    publishRoomEvent,
    closePeer,
    avatarColorForPeerId,
    MAX_ROOM_PEERS,
    MAX_VOICE_PEERS = 0,
    tokensMatch,
    sessionAvatarColorKey,
    queueRoomOccupancyTransition,
    findRoomBan,
    logger,
    leases,
    summaries,
    buildRoomSnapshot,
    nativeVoiceCapability,
    leaveVoiceRoom
  } = deps;

  function countVoicePeers(): number {
    let total = 0;
    for (const room of presenceRooms.values()) total += room.peers.size;
    return total;
  }
  const voiceJoinStates = new Map<string, { latestAuthorized: number; pending: number }>();
  let joinRequestSequenceCounter = 0;

  function attachVoiceTransport(connection: WsConnection, roomId: string, peerId: string, sessionToken: string) {
    const transport = { id: crypto.randomBytes(16).toString('hex'), connection };
    connection.activeVoice = { roomId, peerId, sessionToken, transportId: transport.id };
    wsRegistry.registerConnectionForRoom(connection, roomId);
    return transport;
  }

  function beginVoiceJoin(joinKey: string): { latestAuthorized: number; pending: number } {
    const joinState = voiceJoinStates.get(joinKey) || { latestAuthorized: 0, pending: 0 };
    joinState.pending += 1;
    voiceJoinStates.set(joinKey, joinState);
    return joinState;
  }

  function authorizeVoiceJoin(joinState: { latestAuthorized: number }, joinRequestSequence: number): boolean {
    if (joinRequestSequence < joinState.latestAuthorized) return false;
    joinState.latestAuthorized = joinRequestSequence;
    return true;
  }

  function finishVoiceJoin(joinKey: string, joinState: { pending: number }): void {
    joinState.pending -= 1;
    if (joinState.pending === 0 && voiceJoinStates.get(joinKey) === joinState) {
      voiceJoinStates.delete(joinKey);
    }
  }

  function beginConnectionVoiceJoin(
    connection: WsConnection,
    roomId: string,
    peerId: string
  ): { roomId: string; peerId: string } {
    const intent = { roomId, peerId };
    connection.pendingVoiceJoin = intent;
    return intent;
  }

  function isCurrentConnectionVoiceJoin(connection: WsConnection, intent: unknown): boolean {
    return !connection.closed && connection.pendingVoiceJoin === intent;
  }

  function finishConnectionVoiceJoin(connection: WsConnection, intent: unknown): void {
    if (connection.pendingVoiceJoin === intent) connection.pendingVoiceJoin = null;
  }

  function cancelConnectionVoiceJoin(
    connection: WsConnection,
    payload: { roomId: string; peerId: string } | null = null
  ): void {
    const pending = connection.pendingVoiceJoin;
    if (!pending) return;
    if (payload && (payload.roomId !== pending.roomId || payload.peerId !== pending.peerId)) return;
    connection.pendingVoiceJoin = null;
  }

  // Gives back a seat this join took: the peer leaves the room and, if the
  // connection still holds that seat, it stops being the connection's voice.
  function releaseSeat(
    connection: WsConnection,
    roomId: string,
    peerId: string,
    transportId: string,
    reason: PeerLeaveReason
  ): void {
    closePeer(roomId, peerId, transportId, reason);
    if (connection.activeVoice?.transportId !== transportId) return;
    connection.activeVoice = null;
    if (!connection.previewRoomIds.has(roomId)) wsRegistry.unregisterConnectionForRoom(connection, roomId);
  }

  function supersededVoiceJoin(connection: WsConnection, roomId: string, transportId = ''): JoinResult {
    if (transportId && connection.activeVoice?.transportId === transportId) {
      releaseSeat(connection, roomId, connection.activeVoice.peerId, transportId, 'replaced');
    }
    return { ok: false, code: 'superseded_join', message: 'Join replaced by a newer connection' };
  }

  // Moderator mutes are stored per gate principal. A lookup failure must block
  // admission: treating an unavailable authority as "not muted" would let a
  // participant bypass moderation simply by reconnecting during a DB outage.
  async function loadServerMute(
    roomId: string,
    peer: { accountUserId?: string; gateGuestPrincipalId?: string }
  ): Promise<boolean> {
    const store = getRoomStore();
    const principal = store.normalizeGatePrincipal({
      accountUserId: peer.accountUserId || null,
      guestPrincipalId: peer.gateGuestPrincipalId || '',
      roomId
    });
    if (!principal) return false;
    return store.isRoomServerMuted({ roomId, principal });
  }

  async function joinVoiceRoom(
    connection: WsConnection,
    payload: ClientCommands['room.join'],
    sessionUser: JoinUser,
    clientIp = '',
    requestId = '',
    scope: 'room' | 'call' = 'room',
    nativePrivateVoice = false
  ): Promise<JoinResult> {
    if (connection.roomSurface === 'widget' && connection.widgetQuiesced) return { ok: false, code: 'room_not_found' };
    const joinRequestSequence = ++joinRequestSequenceCounter;
    const { roomId, peerId, sessionToken } = payload;
    const attemptedAt = new Date();
    const name = sessionUser ? cleanName(sessionUser.displayName || sessionUser.login) : cleanGuestName(payload.name);

    // `auth-<userId>` is the API's own account peer id (shared/validation), so
    // a voice peer may never claim it.
    if (isReservedPeerId(peerId)) {
      return { ok: false, code: 'invalid_join', message: 'Invalid room, peer, or session token' };
    }

    const currentPeer = presenceRooms.get(roomId)?.peers?.get(peerId);
    if (currentPeer && !tokensMatch(currentPeer.sessionToken, sessionToken)) {
      return { ok: false, code: 'invalid_session', message: INVALID_PEER_SESSION };
    }
    let leaseClaim = leases.claim(roomId, peerId, sessionToken, joinRequestSequence);
    if (leaseClaim.state === 'busy') {
      return { ok: false, code: 'superseded_join', message: 'Another replacement already owns recovery' };
    }
    if (leaseClaim.state === 'failed-finalizer') {
      try {
        await leases.retryFailedFinalizer(leaseClaim.record);
      } catch {
        return { ok: false, code: 'reconnect_finalize_failed', message: CLEANUP_INCOMPLETE };
      }
      leaseClaim = leases.claim(roomId, peerId, sessionToken, joinRequestSequence);
    }
    if (leaseClaim.state === 'terminal') {
      return { ok: false, code: 'superseded_join', message: SESSION_TERMINATED };
    }
    if (leaseClaim.state === 'finalizing') {
      try {
        await leaseClaim.record.finalizerPromise;
      } catch {
        return { ok: false, code: 'reconnect_finalize_failed', message: CLEANUP_INCOMPLETE };
      }
      leaseClaim = leases.claim(roomId, peerId, sessionToken, joinRequestSequence);
      if (leaseClaim.state === 'terminal') {
        return { ok: false, code: 'superseded_join', message: SESSION_TERMINATED };
      }
      if (leaseClaim.state !== 'none') {
        return { ok: false, code: 'reconnect_finalize_failed', message: CLEANUP_INCOMPLETE };
      }
    }

    const joinKey = `${roomId}:${peerId}`;
    const joinState = beginVoiceJoin(joinKey);
    const connectionJoinIntent = beginConnectionVoiceJoin(connection, roomId, peerId);
    let claimCompleted = false;
    let terminalClaimFailure = false;
    const claimedSessionWasTerminated = () =>
      leaseClaim.state === 'claimed' &&
      (!leases.isCurrent(leaseClaim.record) || leaseClaim.record.state !== 'claimed-by-replacement');
    try {
      // Register the request before the first await. Otherwise an older join
      // delayed in room/ban lookup could start a fresh generation after a newer
      // request has already completed and incorrectly replace it.
      const room = await getRoom(roomId);
      if (claimedSessionWasTerminated()) {
        return { ok: false, code: 'superseded_join', message: SESSION_TERMINATED };
      }
      if (!isCurrentConnectionVoiceJoin(connection, connectionJoinIntent)) {
        return supersededVoiceJoin(connection, roomId);
      }
      if (
        scope === 'call'
          ? room?.kind !== 'call' || !sessionUser
          : !roomAllowsSurface(room, connection.roomSurface ?? 'main')
      ) {
        terminalClaimFailure = true;
        wsRegistry.sendToConnection(connection, buildServerEnvelope('room.not_found', { roomId }));
        return { ok: false, code: 'room_not_found' };
      }

      if (!room) throw new Error('Room disappeared after scope validation');
      if (payload.explicit && scope === 'room' && room.kind === 'main' && leaseClaim.state === 'none') {
        conversion?.attempt(metricsPerson(sessionUser?.id ?? null, payload.guestId), roomId, attemptedAt);
      }
      const roomBan = await findRoomBan(roomId, sessionUser?.id, clientIp);
      if (claimedSessionWasTerminated()) {
        return { ok: false, code: 'superseded_join', message: SESSION_TERMINATED };
      }
      if (!isCurrentConnectionVoiceJoin(connection, connectionJoinIntent)) {
        return supersededVoiceJoin(connection, roomId);
      }
      if (roomBan) {
        terminalClaimFailure = true;
        return { ok: false, code: 'room_banned', message: 'Вы заблокированы в этой комнате' };
      }

      const initialPeer = room.peers.get(peerId);
      if (initialPeer && !tokensMatch(initialPeer.sessionToken, sessionToken)) {
        terminalClaimFailure = true;
        return { ok: false, code: 'invalid_session', message: INVALID_PEER_SESSION };
      }

      // Account-only call seats use short-lived session proof. The normal
      // room identity persists a fixed peer token across visits.
      const identityResult =
        scope === 'call'
          ? { status: 'claimed' as const, identity: null }
          : await getRoomStore().getOrCreatePeerIdentity({
              roomId,
              peerId,
              sessionToken,
              displayName: name,
              avatarColorKey: sessionAvatarColorKey(sessionUser)
            });
      if (claimedSessionWasTerminated()) {
        return { ok: false, code: 'superseded_join', message: SESSION_TERMINATED };
      }
      if (!isCurrentConnectionVoiceJoin(connection, connectionJoinIntent)) {
        return supersededVoiceJoin(connection, roomId);
      }
      // Null only if the identity row vanished mid-transaction.
      if (!identityResult) throw new Error('the peer identity vanished while it was being created');
      if (identityResult.status === 'token_mismatch') {
        terminalClaimFailure = true;
        return { ok: false, code: 'invalid_session', message: INVALID_PEER_SESSION };
      }
      const avatarColorKey = identityResult.identity?.avatarColorKey || avatarColorForPeerId(peerId);
      let persistedServerMuted: boolean;
      try {
        persistedServerMuted = await loadServerMute(roomId, {
          accountUserId: sessionUser?.id || '',
          gateGuestPrincipalId: identityResult.identity?.id || ''
        });
      } catch {
        terminalClaimFailure = true;
        return {
          ok: false,
          code: 'server_mute_unavailable',
          message: 'Не удалось проверить ограничения микрофона. Попробуйте ещё раз.'
        };
      }
      if (!authorizeVoiceJoin(joinState, joinRequestSequence)) {
        return supersededVoiceJoin(connection, roomId);
      }

      if (scope === 'call' && sessionUser) {
        for (const socket of wsRegistry.findAccountConnections(sessionUser.id)) {
          if (socket === connection || !socket.activeVoice || socket.activeVoice.roomId === roomId) continue;
          await leaveVoiceRoom(socket, socket.activeVoice, { cancelPendingJoin: false });
        }
      }
      if (
        connection.activeVoice &&
        (connection.activeVoice.roomId !== roomId || connection.activeVoice.peerId !== peerId)
      ) {
        await leaveVoiceRoom(connection, connection.activeVoice, { cancelPendingJoin: false });
      }

      if (
        !isCurrentConnectionVoiceJoin(connection, connectionJoinIntent) ||
        joinState.latestAuthorized !== joinRequestSequence ||
        claimedSessionWasTerminated()
      ) {
        return supersededVoiceJoin(connection, roomId);
      }

      // Re-read after every asynchronous authorization step. Concurrent joins for
      // the same peer must replace the latest live transport, not a stale snapshot.
      const previous = room.peers.get(peerId);
      if (previous && !tokensMatch(previous.sessionToken, sessionToken)) {
        return { ok: false, code: 'invalid_session', message: INVALID_PEER_SESSION };
      }
      const reconnecting = Boolean(previous);

      const maxRoomPeers = scope === 'call' ? 2 : MAX_ROOM_PEERS;
      if (!reconnecting && room.peers.size >= maxRoomPeers) {
        wsRegistry.sendToConnection(connection, buildServerEnvelope('room.full', { roomId, maxRoomPeers }));
        return { ok: false, code: 'room_full' };
      }

      // The SFU shares one host with the API and the database: past its
      // memory and CPU budget it takes the whole server down, so new people
      // wait while those already in voice (and reconnecting) keep their seat.
      if (!reconnecting && MAX_VOICE_PEERS > 0 && countVoicePeers() >= MAX_VOICE_PEERS) {
        wsRegistry.sendToConnection(
          connection,
          buildServerEnvelope('server.full', { roomId, maxVoicePeers: MAX_VOICE_PEERS })
        );
        return { ok: false, code: 'server_full' };
      }

      if (previous) {
        previous.closed = true;
        previous.replaced = true;
      }

      const transport = attachVoiceTransport(connection, roomId, peerId, sessionToken);
      const mediaBarrier = !payload.nativeVoiceOwnerV2
        ? deps.requireLegacyRoom
        : !payload.nativeVoiceMixedV1
          ? deps.requireMixedCompatibility
          : !payload.nativeVoiceH264Receive
            ? deps.requireRawVideoCompatibility
            : undefined;
      const waitForLegacyMedia = scope === 'room' && roomAllowsSurface(room, 'main') && mediaBarrier;
      const guestAvatar =
        !sessionUser && roomAllowsSurface(room, 'main')
          ? resolveGuestAvatar(payload.guestAvatar ?? null, payload.guestAvatarAccent, previous?.guestAvatar)
          : null;
      const presence = presenceRooms.get(roomId);
      const displayJoinedAt = previous
        ? previous.displayJoinedAt
        : resumeClock(presence, peerId, sessionUser?.id || '', sessionToken);
      const peer = {
        ...(displayJoinedAt && { displayJoinedAt }),
        closed: false,
        replaced: false,
        deafened: previous?.deafened ?? false,
        accountUserId: sessionUser?.id || '',
        avatarAccent: sessionUser?.avatarAccent || null,
        avatarColorKey,
        avatarUrl: avatarUrl(sessionUser?.avatarKey),
        ...(sessionUser?.hatWorn !== undefined && { hat: sessionUser.hatWorn }),
        guestAvatar,
        id: peerId,
        gateGuestPrincipalId: identityResult.identity?.id || '',
        client: connection.client,
        desktopVersion:
          connection.client === 'desktop_app' ? (payload.desktopVersion ?? previous?.desktopVersion ?? null) : null,
        ...(payload.nativeVoiceReceive && { nativeVoiceReceive: payload.nativeVoiceReceive }),
        ...(payload.nativeVoiceOwnerV2 && { nativeVoiceOwnerV2: payload.nativeVoiceOwnerV2 }),
        ...(payload.nativeVoiceMixedV1 && { nativeVoiceMixedV1: true as const }),
        ...(payload.nativeVoiceH264Receive && { nativeVoiceH264Receive: true as const }),
        mediaAdmissionPending: waitForLegacyMedia
          ? payload.nativeVoiceOwnerV2 && payload.nativeVoiceMixedV1
            ? ('raw-video' as const)
            : true
          : false,
        ...(payload.nativeVoicePolicyUpdates && { nativeVoicePolicyUpdates: payload.nativeVoicePolicyUpdates }),
        ...(previous?.nativeVoiceAttempt &&
          previous.accountUserId === sessionUser?.id && {
            nativeVoiceAttempt: previous.nativeVoiceAttempt
          }),
        ...(connection.client === 'desktop_app' &&
          sessionUser &&
          payload.nativeVoiceReceive &&
          payload.nativeVoicePreference && { nativeVoicePreference: payload.nativeVoicePreference }),
        os: connection.device?.os ?? '',
        browser: connection.device?.browser ?? '',
        guestId: sessionUser ? '' : normalizeGuestId(payload.guestId),
        clientId: normalizeGuestId(payload.clientId) || normalizeGuestId(payload.guestId),
        ip: clientIp || '',
        joinedAt: previous?.joinedAt ?? Date.now(),
        ...(previous?.hatTimeZone !== undefined &&
          previous.accountUserId === sessionUser?.id && { hatTimeZone: previous.hatTimeZone }),
        ...(previous?.metricsAdmittedAt !== undefined && { metricsAdmittedAt: previous.metricsAdmittedAt }),
        ...(previous?.metricsPresenceLostAt !== undefined && { metricsPresenceLostAt: previous.metricsPresenceLostAt }),
        ...(previous?.metricsPresenceGaps && { metricsPresenceGaps: previous.metricsPresenceGaps }),
        muted: Boolean(previous?.muted || persistedServerMuted),
        name: reconnecting && !sessionUser ? (previous?.name ?? name) : name,
        camera: previous?.camera ?? false,
        mediaClaims: previous?.mediaClaims,
        screen: previous?.screen ?? false,
        screenAudio: previous?.screenAudio ?? false,
        screenProfileId: previous?.screenProfileId ?? '',
        screenStreamId: previous?.screenStreamId ?? '',
        serverMuted: Boolean(previous?.serverMuted || persistedServerMuted),
        viewedScreenPeerId: previous?.viewedScreenPeerId ?? '',
        voice: rejoinedVoice(previous?.voice),
        sessionToken,
        transport
      };
      const guestAvatarChanged = previous && (previous.guestAvatar ?? null) !== guestAvatar;
      const accountProfileChanged = Boolean(
        previous &&
        sessionUser &&
        (previous.accountUserId !== peer.accountUserId ||
          previous.avatarAccent !== peer.avatarAccent ||
          previous.avatarColorKey !== peer.avatarColorKey ||
          previous.avatarUrl !== peer.avatarUrl ||
          (previous.hat ?? null) !== (peer.hat ?? null) ||
          previous.name !== peer.name)
      );
      room.peers.set(peerId, peer);
      if (leaseClaim.state === 'claimed') {
        claimCompleted = leases.completeClaimed(leaseClaim.record, transport.id);
      }
      room.updatedAt = peer.joinedAt;
      // In-memory call clock on the presence record (room here is the DB room
      // with attached peers): starts with the first live peer, cleared when the
      // room empties (closePeer). Deliberately never persisted to the database.
      if (presence && !presence.voiceActiveSince) presence.voiceActiveSince = Date.now();

      if (!reconnecting) {
        // Announce synchronously with the initial insert. A reconnect may replace
        // this transport while occupancy persistence is pending; deferring the
        // announcement until afterward could leave a real peer undiscoverable.
        summaries?.invalidateRecipients(roomId);
        publishRoomEvent(
          roomId,
          buildServerEnvelope('room.peer.joined', { roomId, peer: publicPeer(peer, roomId) }),
          peerId
        );
        summaries?.schedule(roomId);
      } else if (guestAvatarChanged || accountProfileChanged) {
        summaries?.invalidateRecipients(roomId);
        publishRoomEvent(roomId, buildServerEnvelope('room.peer.updated', { roomId, peer: publicPeer(peer, roomId) }));
        summaries?.schedule(roomId);
      }

      if (waitForLegacyMedia) {
        try {
          await waitForLegacyMedia(roomId);
        } catch {
          releaseSeat(connection, roomId, peerId, transport.id, 'lost');
          return { ok: false, code: 'room_media_unavailable', message: CLEANUP_INCOMPLETE };
        }
        if (
          !isCurrentConnectionVoiceJoin(connection, connectionJoinIntent) ||
          room.peers.get(peerId)?.transport?.id !== transport.id
        ) {
          return supersededVoiceJoin(connection, roomId, transport.id);
        }
        peer.mediaAdmissionPending = false;
      }

      try {
        if (scope !== 'call') await queueRoomOccupancyTransition(roomId);
      } catch (error) {
        // Presence was already committed in memory. Keep the resync protocol
        // live by delivering the authoritative snapshot even when the
        // best-effort occupancy marker cannot be persisted.
        logger.error(
          {
            evt: LOG_EVENTS.ROOM_OCCUPANCY_PERSIST_FAILED,
            roomId: connection.roomSurface === 'widget' ? undefined : roomId,
            err: connection.roomSurface === 'widget' ? undefined : error
          },
          'failed to persist room occupancy'
        );
      }

      if (
        !isCurrentConnectionVoiceJoin(connection, connectionJoinIntent) ||
        room.peers.get(peerId)?.transport?.id !== transport.id
      ) {
        return supersededVoiceJoin(connection, roomId, transport.id);
      }

      // A ban evicts the peers its post-commit roster read finds, so one that
      // committed after the check above, before this seat was taken, missed it.
      // Check again with the seat taken: a ban committed later finds the peer.
      let lateBan: ActiveBanRecord | null;
      try {
        lateBan = await findRoomBan(roomId, sessionUser?.id, clientIp);
      } catch (error) {
        releaseSeat(connection, roomId, peerId, transport.id, 'lost');
        throw error;
      }
      if (lateBan) {
        releaseSeat(connection, roomId, peerId, transport.id, 'banned');
        return { ok: false, code: 'room_banned', message: 'Вы заблокированы в этой комнате' };
      }

      const ownerEligible =
        scope === 'room' &&
        payload.nativeVoiceOwnerV2 &&
        payload.nativeVoiceReceive &&
        payload.nativeVoicePreference === 'on' &&
        (room.kind ?? 'main') === 'main' &&
        (await deps.nativeVoiceOwnerEligible?.(roomId, peerId).catch(() => false));
      const mixedEligible =
        ownerEligible &&
        payload.nativeVoiceMixedV1 &&
        (await deps.nativeVoiceMixedEligible?.(roomId, peerId).catch(() => false));
      const snapshot = await buildRoomSnapshot(roomId, 'active', scope === 'call' ? 'call' : undefined);
      if (
        !isCurrentConnectionVoiceJoin(connection, connectionJoinIntent) ||
        room.peers.get(peerId)?.transport?.id !== transport.id
      ) {
        return supersededVoiceJoin(connection, roomId, transport.id);
      }
      const admittedAt = Date.now();
      if (peer.metricsAdmittedAt === undefined) {
        peer.metricsAdmittedAt = admittedAt;
        if (scope === 'room' && room.kind === 'main' && peer.guestId) {
          conversion?.guestAdmission(peer.guestId, new Date(peer.metricsAdmittedAt));
        }
      } else if (peer.metricsPresenceLostAt !== undefined && peer.metricsPresenceLostAt < admittedAt) {
        peer.metricsPresenceGaps = [...(peer.metricsPresenceGaps ?? []), [peer.metricsPresenceLostAt, admittedAt]];
      }
      delete peer.metricsPresenceLostAt;
      if (hats && sessionUser) peer.hatTimeZone ??= payload.timeZone ?? DEFAULT_HAT_TIME_ZONE;
      if (!reconnecting) {
        hats?.joined({
          joinerUserId: sessionUser?.id ?? null,
          roomAccountUserIds: [...room.peers.values()].flatMap((seated) =>
            seated.accountUserId ? [seated.accountUserId] : []
          ),
          people: room.peers.size,
          timeZone: payload.timeZone
        });
      }
      if (snapshot) {
        const capability = (room.kind ?? 'main') === 'main' ? nativeVoiceCapability?.(roomId, peerId) : undefined;
        const nativeVoice =
          capability?.stage === 'receive' && !payload.nativeVoiceReceive
            ? { ...capability, stage: 'internal-join' as const }
            : capability?.stage === 'receive' && ownerEligible
              ? { ...capability, ownerV2: true as const, ...(mixedEligible && { mixedV1: true as const }) }
              : capability;
        wsRegistry.sendToConnection(
          connection,
          buildServerEnvelope(
            'room.snapshot',
            { ...snapshot, ...(nativeVoice && { nativeVoice }), ...(nativePrivateVoice && { nativePrivateVoice }) },
            requestId
          )
        );
      }

      return { ok: true, reconnecting };
    } finally {
      if (leaseClaim.state === 'claimed' && !claimCompleted) {
        if (terminalClaimFailure) leases.terminate(leaseClaim.record, 'join-rejected');
        else leases.restoreClaimed(leaseClaim.record);
      }
      finishConnectionVoiceJoin(connection, connectionJoinIntent);
      finishVoiceJoin(joinKey, joinState);
    }
  }

  return {
    /** The latest join request's sequence number. */
    sequence: () => joinRequestSequenceCounter,
    joinVoiceRoom: (
      connection: WsConnection,
      payload: ClientCommands['room.join'],
      user: JoinUser,
      ip?: string,
      requestId?: string
    ) => joinVoiceRoom(connection, payload, user, ip, requestId),
    joinCallVoice: (
      connection: WsConnection,
      target: { roomId: string; peerId: string; seatToken: string; nativePrivateVoice?: true },
      user: NonNullable<JoinUser>,
      ip: string,
      requestId?: string
    ) =>
      joinVoiceRoom(
        connection,
        { roomId: target.roomId, peerId: target.peerId, sessionToken: target.seatToken, name: '' },
        user,
        ip,
        requestId,
        'call',
        connection.client === 'desktop_app' && target.nativePrivateVoice === true
      ),
    cancelConnectionVoiceJoin
  };
}
