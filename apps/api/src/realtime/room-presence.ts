// The in-memory voice roster of every room: who is in it, delivering room
// events to them, taking a peer out and keeping the durable active/empty
// marker of each room in step with the roster.

import type { NativeVoiceMediaSource, NativeVoicePreference } from '@voiceroom/shared/contracts/admission';
import type { PeerLeaveReason } from '@voiceroom/shared/contracts/realtime';
import type { RoomMediaRegion } from '@voiceroom/shared/contracts/rooms';
import type { ServerEnvelope } from '@voiceroom/shared/realtime';
import type { Logger } from 'pino';
import type { AdmissionPeer } from '../domains/admission/admission.service.ts';
import type { NativeVoiceAttempt } from '../domains/admission/native-voice.service.ts';
import { LOG_EVENTS } from '../lib/log-events.ts';
import type { RoomKind } from '../domains/rooms/room-surface.policy.ts';
import { isDesktopClient } from '@voiceroom/shared/account-security';
import { publicPeer, type PresencePeer } from '../domains/rooms/room-views.ts';
import { buildServerEnvelope } from './envelope.ts';
import type { PendingClocks } from './call-clocks.ts';
import type { ConnectionRegistry } from './registry.ts';
import { clearViewedScreenPeerReferences } from './room-runtime.ts';

export interface RosterPeer extends PresencePeer {
  /** Client zone for the New Year hat, retained for the life of an admitted account seat. */
  hatTimeZone?: string;
  metricsAdmittedAt?: number;
  metricsPresenceLostAt?: number;
  metricsPresenceGaps?: readonly (readonly [number, number])[];
  desktopVersion?: string | null;
  nativeVoicePreference?: NativeVoicePreference;
  nativeVoiceReceive?: true;
  nativeVoiceOwnerV2?: true;
  nativeVoiceMixedV1?: true;
  nativeVoiceH264Receive?: true;
  mediaAdmissionPending?: boolean | 'raw-video';
  nativeVoicePolicyUpdates?: true;
  nativeVoiceAttempt?: NativeVoiceAttempt;
  closed?: boolean;
  replaced?: boolean;
}

export interface PresenceRoom {
  pendingClocks?: PendingClocks;
  kind?: RoomKind;
  isStatic?: boolean;
  widgetChatEnabled?: boolean;
  id: string;
  peers: Map<string, RosterPeer>;
  updatedAt?: number;
  voiceActiveSince?: number | null;
  mediaRegion?: RoomMediaRegion;
  mediaRevision?: number;
  mediaSwitched?: boolean;
}

type RoomMedia = Pick<PresenceRoom, 'id' | 'mediaRegion' | 'mediaRevision'>;

export interface OccupancyStore {
  markRoomActive(roomId: string, at: number): Promise<unknown>;
  markRoomEmpty(roomId: string): Promise<unknown>;
  resetEmptyRoomMediaRegion?(region: RoomMediaRegion, roomId: string): Promise<RoomMedia[]>;
  pruneRooms(now: number): Promise<unknown>;
  getRoom(roomId: string): Promise<unknown>;
}

export interface RoomPresenceDeps {
  store(): OccupancyStore;
  sockets: Pick<ConnectionRegistry, 'sendToConnection'>;
  previewSubscribers?: ConnectionRegistry['roomDetailSubscribers'] | undefined;
  onRosterChange?: ((roomId: string) => void) | undefined;
  onPeerLeft?: ((room: PresenceRoom, peer: RosterPeer) => void) | undefined;
  /** Where an emptied room's next call starts; without it the room keeps its server. */
  defaultMediaRegion?: RoomMediaRegion | undefined;
  logger(): Pick<Logger, 'error'>;
  occupancyRetry: { baseMs: number; maxMs: number };
  roster: { waitMs: number; pollMs: number };
}

export function createRoomPresence(deps: RoomPresenceDeps) {
  const rooms = new Map<string, PresenceRoom>();
  const occupancyQueue = new Map<string, Promise<void>>();
  const occupancyRetries = new Map<string, { attempt: number; timer: ReturnType<typeof setTimeout> | null }>();

  function room(roomId: string): PresenceRoom {
    let current = rooms.get(roomId);
    if (!current) {
      current = { id: roomId, peers: new Map(), updatedAt: Date.now() };
      rooms.set(roomId, current);
    }
    return current;
  }

  function syncMediaAssignment(stored: RoomMedia): void {
    const presence = rooms.get(stored.id);
    const revision = stored.mediaRevision ?? 0;
    if (!presence || !stored.mediaRegion || revision < (presence.mediaRevision ?? 0)) return;
    if (presence.peers.size > 0 && presence.mediaRegion && presence.mediaRegion !== stored.mediaRegion) {
      presence.mediaSwitched = true;
    }
    presence.mediaRegion = stored.mediaRegion;
    presence.mediaRevision = revision;
  }

  /** Joins a stored room with its live roster (the roster object is shared, not copied). */
  function attach<T extends RoomMedia & { kind?: RoomKind; isStatic?: boolean; peers?: Map<string, RosterPeer> }>(
    dbRoom: T | null
  ): (T & { peers: Map<string, RosterPeer> }) | null {
    if (!dbRoom) return null;
    const presence = room(dbRoom.id);
    presence.kind = dbRoom.kind ?? 'main';
    if (dbRoom.isStatic !== undefined) presence.isStatic = dbRoom.isStatic;
    syncMediaAssignment(dbRoom);
    if (dbRoom.peers instanceof Map && dbRoom.peers !== presence.peers) {
      for (const [peerId, peer] of dbRoom.peers) {
        if (!presence.peers.has(peerId)) presence.peers.set(peerId, peer);
      }
    }
    return Object.assign(dbRoom, { peers: presence.peers });
  }

  function clearRetry(roomId: string): void {
    const retry = occupancyRetries.get(roomId);
    if (!retry) return;
    if (retry.timer) clearTimeout(retry.timer);
    occupancyRetries.delete(roomId);
  }

  function scheduleRetry(roomId: string): void {
    const current = occupancyRetries.get(roomId);
    if (current?.timer) return;
    const attempt = (current?.attempt || 0) + 1;
    const delay = Math.min(deps.occupancyRetry.baseMs * 2 ** Math.max(0, attempt - 1), deps.occupancyRetry.maxMs);
    const retry: { attempt: number; timer: ReturnType<typeof setTimeout> | null } = { attempt, timer: null };
    retry.timer = setTimeout(() => {
      if (occupancyRetries.get(roomId) !== retry) return;
      retry.timer = null;
      void queueOccupancy(roomId).catch((error: unknown) => {
        deps.logger().error(
          {
            evt: LOG_EVENTS.ROOM_OCCUPANCY_RETRY_FAILED,
            err: rooms.get(roomId)?.kind === 'widget' ? undefined : error
          },
          'failed to retry room occupancy persistence'
        );
      });
    }, delay);
    retry.timer?.unref?.();
    occupancyRetries.set(roomId, retry);
  }

  // Transitions for one room run one after another, so a late "empty" can
  // never overwrite a newer "active". A failed write retries with backoff.
  function queueOccupancy(roomId: string): Promise<void> {
    const previous = occupancyQueue.get(roomId) || Promise.resolve();
    const transition = previous
      .catch(() => {})
      .then(async () => {
        const current = rooms.get(roomId);
        if (current && current.peers.size > 0) {
          await deps.store().markRoomActive(roomId, current.updatedAt || Date.now());
          return;
        }
        await deps.store().markRoomEmpty(roomId);
        // The server choice lasts one call: the next one starts on the default.
        if (deps.defaultMediaRegion) {
          const reset = await deps.store().resetEmptyRoomMediaRegion?.(deps.defaultMediaRegion, roomId);
          for (const stored of reset ?? []) syncMediaAssignment(stored);
        }
      });
    occupancyQueue.set(roomId, transition);
    void transition.then(
      () => {
        if (occupancyQueue.get(roomId) !== transition) return;
        occupancyQueue.delete(roomId);
        clearRetry(roomId);
      },
      () => {
        if (occupancyQueue.get(roomId) !== transition) return;
        occupancyQueue.delete(roomId);
        scheduleRetry(roomId);
      }
    );
    return transition;
  }

  // A seat whose socket closed reaches nobody until its reconnect lease ends;
  // that counts as sent, so the seat is kept for the rejoin.
  function sendToPeer(peer: RosterPeer | null | undefined, envelope: ServerEnvelope): boolean {
    const transport = peer?.transport;
    const sent = transport
      ? transport.connection === null || deps.sockets.sendToConnection(transport.connection, envelope)
      : false;
    if (!sent && peer) peer.closed = true;
    return sent;
  }

  // One room event to everyone who follows the room: each peer over its own
  // socket (a peer whose socket fails leaves as lost), then each socket that
  // previews the room without being in its call.
  function publish(roomId: string, envelope: ServerEnvelope, exceptPeerId = ''): void {
    const target = rooms.get(roomId);
    if (target) {
      const failedPeers: RosterPeer[] = [];
      for (const peer of target.peers.values()) {
        if (peer.id !== exceptPeerId && !sendToPeer(peer, envelope)) failedPeers.push(peer);
      }
      for (const peer of failedPeers) closePeer(roomId, peer.id, peer.transport?.id, 'lost');
      if (failedPeers.length > 0) deps.onRosterChange?.(roomId);
    }
    for (const connection of deps.previewSubscribers?.(roomId) ?? []) {
      if (connection.activeVoice?.roomId === roomId || !connection.previewRoomIds.has(roomId)) continue;
      deps.sockets.sendToConnection(connection, envelope);
    }
  }

  function publishClearedScreenViewers(target: PresenceRoom, ownerPeerId: string): void {
    for (const viewer of clearViewedScreenPeerReferences(target, ownerPeerId)) {
      publish(
        target.id,
        buildServerEnvelope('room.peer.updated', { roomId: target.id, peer: publicPeer(viewer, target.id) })
      );
    }
  }

  // Only the transport that owns the seat can close it: a replaced tab's late
  // close must not remove its replacement.
  function closePeer(
    roomId: string,
    peerId: string,
    transportId: string | undefined,
    reason: PeerLeaveReason = 'left'
  ): void {
    const target = rooms.get(roomId);
    if (!target) return;
    const current = target.peers.get(peerId);
    if (!current || !transportId || current.transport?.id !== transportId) return;

    current.closed = true;
    target.peers.delete(peerId);
    if (!current.replaced) {
      // A reconnect keeps the seat (and its joinedAt), so this is the end of the stay.
      deps.onPeerLeft?.(target, current);
      publishClearedScreenViewers(target, peerId);
      publish(roomId, buildServerEnvelope('room.peer.left', { roomId, peerId, reason }));
      deps.onRosterChange?.(roomId);
    }
    if (target.peers.size === 0) {
      // The call ended: reset the in-memory call clock (never persisted).
      target.voiceActiveSince = null;
      delete target.pendingClocks;
      delete target.mediaSwitched;
      if (target.kind === 'call') return;
      void queueOccupancy(roomId).catch((error: unknown) => {
        deps.logger().error(
          {
            evt: LOG_EVENTS.ROOM_OCCUPANCY_PERSIST_FAILED,
            roomId: target.kind === 'widget' ? undefined : roomId,
            err: target.kind === 'widget' ? undefined : error
          },
          'failed to persist room occupancy'
        );
      });
    } else {
      target.updatedAt = Date.now();
    }
  }

  function ownerRoomCompatible(roomId: string, requireMixed = false): boolean {
    const room = rooms.get(roomId);
    if (!room || (room.kind ?? 'main') !== 'main' || !room.peers.size) return false;
    for (const peer of room.peers.values()) {
      const socket = peer.transport?.connection;
      const seat = socket?.activeVoice;
      if (
        !peer.nativeVoiceOwnerV2 ||
        (requireMixed && !peer.nativeVoiceMixedV1) ||
        peer.closed ||
        peer.replaced ||
        (peer.mediaAdmissionPending && peer.mediaAdmissionPending !== 'raw-video') ||
        !socket ||
        socket.closed ||
        seat?.roomId !== roomId ||
        seat.peerId !== peer.id ||
        seat.transportId !== peer.transport?.id
      )
        return false;
    }
    return true;
  }

  function mixedRoomCompatible(roomId: string): boolean {
    return ownerRoomCompatible(roomId, true);
  }

  function rawVideoRoomCompatible(roomId: string): boolean {
    const room = rooms.get(roomId);
    return (
      !!room &&
      mixedRoomCompatible(roomId) &&
      [...room.peers.values()].every((peer) => peer.nativeVoiceH264Receive === true)
    );
  }

  function mixedMediaAuthorized(roomId: string, peerId: string, sources: readonly NativeVoiceMediaSource[]): boolean {
    const peer = rooms.get(roomId)?.peers.get(peerId);
    if (!peer || !currentRosterPeer(roomId, peerId)?.nativeVoiceMixedV1) return false;
    const now = Date.now();
    return sources.every((source) => {
      const kind = source === 'camera' ? 'camera' : 'screen';
      return (peer[kind] && peer.grantedMedia?.[kind] === true) || (peer.mediaClaims?.[kind]?.expiresAt ?? 0) > now;
    });
  }

  function currentRosterPeer(roomId: string, peerId: string): AdmissionPeer | null {
    const peer = rooms.get(roomId)?.peers.get(peerId);
    if (
      !peer ||
      peer.closed ||
      peer.replaced ||
      peer.mediaAdmissionPending ||
      !peer.transport?.id ||
      !peer.transport.connection ||
      peer.transport.connection.closed
    )
      return null;
    const { connection, id } = peer.transport;
    const active = connection.activeVoice;
    const desktop =
      isDesktopClient(connection.client) &&
      peer.os === 'Windows' &&
      active?.roomId === roomId &&
      active.peerId === peerId &&
      active.transportId === id;
    return Object.freeze({
      sessionToken: peer.sessionToken || '',
      accountUserId: peer.accountUserId || null,
      gateGuestPrincipalId: peer.gateGuestPrincipalId || '',
      transportId: id,
      ...(peer.nativeVoiceOwnerV2 &&
        active?.roomId === roomId &&
        active.peerId === peerId &&
        active.transportId === id && {
          nativeVoiceOwnerV2: true,
          ...(peer.nativeVoiceMixedV1 && { nativeVoiceMixedV1: true as const })
        }),
      ...(desktop && {
        desktop,
        authSessionHash: connection.authSessionHash,
        ...(peer.nativeVoiceReceive && { nativeVoiceReceive: true }),
        ...(peer.nativeVoicePreference && { nativeVoicePreference: peer.nativeVoicePreference })
      })
    });
  }

  // The client sends its realtime join just before asking for a media token,
  // so admission waits a moment for the join to land.
  async function waitForRosterPeer(
    roomId: string,
    peerId: string,
    timeoutMs = deps.roster.waitMs
  ): Promise<AdmissionPeer | null> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const peer = currentRosterPeer(roomId, peerId);
      if (peer || Date.now() >= deadline) return peer || null;
      await new Promise((resolve) => setTimeout(resolve, deps.roster.pollMs));
    }
  }

  // Every room known active in memory is reconciled before the durable
  // idle-room sweep. If the database is unavailable the sweep fails closed,
  // so an old empty_since marker cannot delete a live room.
  async function prune(now = Date.now()): Promise<void> {
    const activeRoomIds = [...rooms.entries()]
      .filter(([, current]) => current.peers.size > 0)
      .map(([roomId]) => roomId);
    await Promise.all(activeRoomIds.map((roomId) => queueOccupancy(roomId)));
    await deps.store().pruneRooms(now);
    for (const roomId of [...rooms.keys()]) {
      if (await deps.store().getRoom(roomId)) continue;
      rooms.delete(roomId);
    }
  }

  /** Stops pending occupancy retries (a closing server must not keep timers alive). */
  function clearOccupancyRetries(): void {
    for (const roomId of [...occupancyRetries.keys()]) clearRetry(roomId);
  }

  function reset(): void {
    rooms.clear();
    occupancyQueue.clear();
    clearOccupancyRetries();
  }

  return {
    rooms,
    room,
    attach,
    syncMediaAssignment,
    sendToPeer,
    publish,
    publishClearedScreenViewers,
    closePeer,
    queueOccupancy,
    waitForRosterPeer,
    currentRosterPeer,
    ownerRoomCompatible,
    mixedRoomCompatible,
    rawVideoRoomCompatible,
    mixedMediaAuthorized,
    prune,
    reset,
    clearOccupancyRetries,
    peerCount: () => [...rooms.values()].reduce((count, current) => count + current.peers.size, 0)
  };
}

export type RoomPresence = ReturnType<typeof createRoomPresence>;
