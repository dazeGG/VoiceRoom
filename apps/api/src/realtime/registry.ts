import crypto from 'node:crypto';
import { cleanPresenceStatus } from '@voiceroom/shared/validation';
import type { PresenceStatus } from '@voiceroom/shared/contracts/users';
import type { ClientKind } from '@voiceroom/shared/contracts/admin';
import { SESSION_ENDED_CLOSE_CODE, type ServerEnvelope, type TypingActivity } from '@voiceroom/shared/realtime';
import type { createTypingThrottle } from './typing-throttle.ts';
import type { ServerEvents } from '@voiceroom/shared/contracts/realtime';
import { buildServerEnvelope, sendWsEnvelope } from './envelope.ts';
import { toWsAccountEvent } from './account-events.ts';
import type { BoundedMap } from '../lib/bounded-map.ts';
import { LOG_EVENTS } from '../lib/log-events.ts';
import { createLogger } from '../lib/logger.ts';
import type { RateLimiter } from '../lib/rate-limit.ts';
import type { RoomSurface } from '../domains/rooms/room-surface.policy.ts';
import type { Logger } from '../platform/types.ts';

export type RealtimeSocket = {
  readyState: number;
  bufferedAmount?: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  terminate?(): void;
};

const MEET_MAX_BUFFERED_BYTES = 64 * 1024;
// What a socket may leave unread before it is dropped. The largest frame is a
// room snapshot: 100 messages, usually tens of kilobytes and about 1 MB if
// every message is as long as allowed. The backlog is read before a frame is
// added, so no single frame trips this, and a client on a slow link has room
// for several of the largest ones. A healthy client's backlog is near zero.
const MAX_BUFFERED_BYTES = 4 * 1024 * 1024;
/** The voice seat a socket holds. */
export type ActiveVoice = { roomId: string; peerId: string; sessionToken: string; transportId: string };
export type WsConnection = {
  /** Trusted upgrade adapter scope, never decoded from client frames. */
  roomSurface?: RoomSurface;
  widgetQuiesced?: boolean;
  id: string;
  userId: string | null;
  guest: boolean;
  authSessionHash: string;
  clientIp: string;
  /** Which client the socket came from, by its user agent; null when it sent none. */
  client: ClientKind | null;
  /** The system and browser the user agent named; empty strings for what it did not name. */
  device?: { os: string; browser: string } | undefined;
  guestIp: string | null;
  socket: RealtimeSocket;
  presenceStatus: PresenceStatus;
  previewRoomIds: Set<string>;
  pendingPreviews?: Map<string, symbol>;
  previewOwners?: Map<string, symbol>;
  activeVoice: ActiveVoice | null;
  /** The voice join this socket asked for last; a newer one supersedes it. */
  pendingVoiceJoin: { roomId: string; peerId: string } | null;
  inboundMessageQueue: Promise<unknown>;
  /** Commands in inboundMessageQueue that have not finished. */
  pendingCommands?: number;
  /** Counts every frame the client sends. */
  inboundFrames?: RateLimiter;
  /** Cut off for not reading; its close event is on the way. */
  dropped?: boolean;
  lastHeartbeatAt: number;
  openedAt: number;
  closed: boolean;
  /** Who this socket types as in a room chat, cached for a minute. */
  typingProfile?: { at: number; typist: RoomTypist };
  roomTypingThrottle?: TypingThrottle;
  dmTypingThrottle?: TypingThrottle;
  /** DM typing may check friendships only so often per window. */
  dmTypingLookups?: RateLimiter;
  dmTypingPermission?: BoundedMap<string, { allowed: boolean; checkedAt: number }>;
};
type RoomTypist = { peerId: string; userId: string | null; name: string };
type TypingThrottle = ReturnType<typeof createTypingThrottle<TypingActivity>>;
type PresenceEntry = { inVoice: boolean; roomId: string | null; presenceStatus: string };
/** The live roster of a room, as far as membership presence reads it. */
type PresenceRoster = { updatedAt?: number | undefined; peers: Map<string, { accountUserId?: string | null }> };

function createConnectionId(prefix: string): string {
  return `${prefix}:${Date.now()}:${crypto.randomBytes(4).toString('hex')}`;
}

/** Where each account with an open socket is (in this room's call or elsewhere), plus the room's own roster. */
function buildRoomMembershipPresenceSnapshot(
  roomId: string,
  room: PresenceRoster | undefined,
  sockets: {
    userConnections: Map<string, Set<WsConnection>>;
    userPresenceStatuses: Map<string, string>;
    presenceRevision: number;
  }
) {
  const byUserId = new Map<string, PresenceEntry[]>();
  for (const [userId, userConnections] of sockets.userConnections) {
    const entries: PresenceEntry[] = [];
    for (const connection of userConnections) {
      entries.push({
        inVoice: connection.activeVoice?.roomId === roomId,
        roomId: connection.activeVoice?.roomId || null,
        presenceStatus: connection.presenceStatus || sockets.userPresenceStatuses.get(userId) || 'online'
      });
    }
    if (entries.length) byUserId.set(userId, entries);
  }
  for (const peer of room?.peers.values() || []) {
    if (!peer.accountUserId) continue;
    const entries = byUserId.get(peer.accountUserId) || [];
    entries.push({ inVoice: true, roomId, presenceStatus: 'online' });
    byUserId.set(peer.accountUserId, entries);
  }
  return {
    byUserId,
    revision: Math.max(room?.updatedAt || 0, sockets.presenceRevision)
  };
}

function createConnectionRegistry({
  maxConnectionsPerUser,
  maxGuestConnectionsPerIp = 0,
  keepaliveMs,
  onPresenceChange,
  onConnectionClose,
  getFriendIds,
  logger = createLogger({ name: 'api' })
}: {
  maxConnectionsPerUser: number;
  maxGuestConnectionsPerIp?: number;
  keepaliveMs: number;
  onPresenceChange?: ((friendId: string, userId: string, online: boolean) => void) | null;
  onConnectionClose?: ((connection: WsConnection) => void) | null;
  getFriendIds?: (userId: string) => Promise<string[]>;
  logger?: Pick<Logger, 'error' | 'warn'>;
}) {
  const userConnections = new Map<string, Set<WsConnection>>();
  const userPresenceStatuses = new Map<string, PresenceStatus>();
  const guestConnectionsByIp = new Map<string, Set<WsConnection>>();
  const roomDetailConnections = new Map<string, Set<WsConnection>>();
  const connections = new Map<string, WsConnection>();
  let presenceRevision = 0;

  function bumpPresenceRevision(): void {
    presenceRevision = Math.max(Date.now(), presenceRevision + 1);
  }

  function connectionCount(userId: string | null | undefined): number {
    if (!userId) return 0;
    const set = userConnections.get(userId);
    return set ? set.size : 0;
  }

  function isUserOnline(userId: string): boolean {
    return connectionCount(userId) > 0 && userPresenceStatuses.get(userId) !== 'offline';
  }

  function createConnectionRecord(
    userId: string | null,
    socket: RealtimeSocket,
    clientIp = '',
    presenceStatus: unknown = 'online',
    authSessionHash: unknown = ''
  ): WsConnection {
    return {
      id: createConnectionId(userId || 'guest'),
      userId: userId || null,
      guest: !userId,
      authSessionHash: userId && typeof authSessionHash === 'string' ? authSessionHash : '',
      clientIp: clientIp || '',
      client: null,
      guestIp: null,
      socket,
      presenceStatus: cleanPresenceStatus(presenceStatus) || 'online',
      previewRoomIds: new Set<string>(),
      activeVoice: null,
      pendingVoiceJoin: null,
      inboundMessageQueue: Promise.resolve(),
      lastHeartbeatAt: Date.now(),
      openedAt: Date.now(),
      closed: false
    };
  }

  function addConnection(
    userId: string,
    socket: RealtimeSocket,
    clientIp = '',
    presenceStatus: unknown = 'online',
    authSessionHash: unknown = ''
  ): WsConnection {
    let set = userConnections.get(userId);
    const wasOffline = !isUserOnline(userId);
    if (!set) {
      set = new Set<WsConnection>();
      userConnections.set(userId, set);
    }
    if (!userPresenceStatuses.has(userId)) {
      userPresenceStatuses.set(userId, cleanPresenceStatus(presenceStatus) || 'online');
    }
    const activePresenceStatus = userPresenceStatuses.get(userId);
    const connection = createConnectionRecord(userId, socket, clientIp, activePresenceStatus, authSessionHash);
    set.add(connection);
    connections.set(connection.id, connection);
    bumpPresenceRevision();

    if (wasOffline && isUserOnline(userId)) {
      void notifyFriendsPresence(userId, true);
    }

    return connection;
  }

  function addGuestConnection(socket: RealtimeSocket, guestIp = 'unknown'): WsConnection {
    const connection = createConnectionRecord(null, socket, guestIp);
    connection.guestIp = guestIp || 'unknown';
    let set = guestConnectionsByIp.get(connection.guestIp);
    if (!set) {
      set = new Set<WsConnection>();
      guestConnectionsByIp.set(connection.guestIp, set);
    }
    set.add(connection);
    connections.set(connection.id, connection);
    return connection;
  }

  async function notifyFriendsPresence(userId: string, online: boolean): Promise<void> {
    if (!onPresenceChange || !getFriendIds || !userId) return;
    let friendIds: string[];
    try {
      friendIds = await getFriendIds(userId);
    } catch (error) {
      logger.error(
        { evt: LOG_EVENTS.WS_PRESENCE_FRIENDS_LOAD_FAILED, userId, online, err: error },
        'failed to load friends for a presence change'
      );
      return;
    }
    for (const friendId of friendIds) {
      onPresenceChange(friendId, userId, online);
    }
  }

  function setUserPresenceStatus(userId: string, presenceStatus: unknown): boolean {
    const normalizedPresenceStatus = cleanPresenceStatus(presenceStatus);
    const set = userConnections.get(userId);
    if (!normalizedPresenceStatus || !set || set.size === 0) return false;

    const wasOnline = isUserOnline(userId);
    const previousPresenceStatus = userPresenceStatuses.get(userId);
    userPresenceStatuses.set(userId, normalizedPresenceStatus);
    for (const connection of set) connection.presenceStatus = normalizedPresenceStatus;
    if (previousPresenceStatus !== normalizedPresenceStatus) bumpPresenceRevision();
    const online = isUserOnline(userId);
    if (online !== wasOnline) void notifyFriendsPresence(userId, online);
    return online;
  }

  function removeConnection(connection: WsConnection | null | undefined): void {
    if (!connection || connection.closed) return;
    connection.closed = true;

    if (onConnectionClose) {
      onConnectionClose(connection);
    }

    unregisterConnectionFromAllRooms(connection);

    if (connection.userId) {
      const wasOnline = isUserOnline(connection.userId);
      const set = userConnections.get(connection.userId);
      if (set) {
        set.delete(connection);
        if (set.size === 0) userConnections.delete(connection.userId);
      }
      bumpPresenceRevision();
      const stillOnline = isUserOnline(connection.userId);
      if (wasOnline && !stillOnline) {
        void notifyFriendsPresence(connection.userId, false);
      }
      if (!userConnections.has(connection.userId)) userPresenceStatuses.delete(connection.userId);
    } else if (connection.guestIp) {
      const set = guestConnectionsByIp.get(connection.guestIp);
      if (set) {
        set.delete(connection);
        if (set.size === 0) guestConnectionsByIp.delete(connection.guestIp);
      }
    }

    connections.delete(connection.id);
  }

  function sendToConnection(connection: WsConnection, envelope: ServerEnvelope): boolean {
    if (connection.roomSurface === 'meet') {
      return sendWsEnvelope(connection.socket, envelope, MEET_MAX_BUFFERED_BYTES);
    }
    if (!connection.dropped && (connection.socket.bufferedAmount ?? 0) > MAX_BUFFERED_BYTES) dropUnread(connection);
    // A failed send ends a voice seat at once. This socket's close event is
    // about to put the seat on its reconnect lease instead, as a lost network
    // does, so until then its frames count as sent.
    return connection.dropped || sendWsEnvelope(connection.socket, envelope);
  }

  // A close frame would only wait behind everything the client has not read,
  // so the socket is cut, which also frees that memory now. Clients take it for
  // a lost connection and reconnect.
  function dropUnread(connection: WsConnection): void {
    connection.dropped = true;
    logger.warn(
      {
        evt: LOG_EVENTS.WS_DROPPED_OVER_LIMIT,
        connId: connection.id,
        userId: connection.userId || undefined,
        limit: 'backlog'
      },
      'ws connection dropped: the client does not read'
    );
    if (connection.socket.terminate) connection.socket.terminate();
    else connection.socket.close();
  }

  function sendToUser(userId: string, envelope: ServerEnvelope): number {
    const set = userConnections.get(userId);
    if (!set || set.size === 0) return 0;
    let delivered = 0;
    const failed: WsConnection[] = [];
    for (const connection of set) {
      // Do not touch lastHeartbeatAt here: a successful send only means the
      // frame was queued locally, not that the client is alive. Liveness is
      // tracked from inbound ping/hello frames so pruneStale can reap
      // half-open sockets that still accept writes.
      if (sendToConnection(connection, envelope)) {
        delivered += 1;
      } else {
        failed.push(connection);
      }
    }
    for (const connection of failed) removeConnection(connection);
    return delivered;
  }

  function broadcastAccountEvent(userId: string, legacyMessage: Parameters<typeof toWsAccountEvent>[0]): number {
    const wsEvent = toWsAccountEvent(legacyMessage);
    if (!wsEvent) return 0;
    return sendToUser(userId, wsEvent);
  }

  function sendReady(connection: WsConnection, payload: ServerEvents['ready']): boolean {
    return sendToConnection(connection, buildServerEnvelope('ready', payload));
  }

  function rejectOverLimit(userId: string): boolean {
    return connectionCount(userId) >= maxConnectionsPerUser;
  }

  function guestConnectionCount(guestIp: string | null | undefined): number {
    const set = guestConnectionsByIp.get(guestIp || 'unknown');
    return set ? set.size : 0;
  }

  function rejectGuestOverLimit(guestIp: string | null | undefined): boolean {
    return maxGuestConnectionsPerIp > 0 && guestConnectionCount(guestIp) >= maxGuestConnectionsPerIp;
  }

  function registerConnectionForRoom(
    connection: WsConnection | null | undefined,
    roomId: string | null | undefined
  ): void {
    if (!connection || !roomId) return;
    let set = roomDetailConnections.get(roomId);
    if (!set) {
      set = new Set<WsConnection>();
      roomDetailConnections.set(roomId, set);
    }
    set.add(connection);
  }

  function unregisterConnectionForRoom(connection: WsConnection, roomId: string): void {
    const set = roomDetailConnections.get(roomId);
    if (!set) return;
    set.delete(connection);
    if (set.size === 0) roomDetailConnections.delete(roomId);
  }

  function unregisterConnectionFromAllRooms(connection: WsConnection): void {
    connection.pendingPreviews?.clear();
    connection.previewOwners?.clear();
    for (const roomId of connection.previewRoomIds || []) {
      unregisterConnectionForRoom(connection, roomId);
    }
    if (connection.activeVoice?.roomId) unregisterConnectionForRoom(connection, connection.activeVoice.roomId);
  }

  function detachAccountRoom(roomId: string, userId: string): void {
    for (const connection of userConnections.get(userId) || []) {
      connection.pendingPreviews?.delete(roomId);
      connection.previewOwners?.delete(roomId);
      connection.previewRoomIds.delete(roomId);
      if (connection.pendingVoiceJoin?.roomId === roomId) connection.pendingVoiceJoin = null;
      unregisterConnectionForRoom(connection, roomId);
    }
  }

  function roomDetailSubscribers(roomId: string): Set<WsConnection> {
    return roomDetailConnections.get(roomId) || new Set<WsConnection>();
  }

  // A voice seat that ended without its socket: every socket still holding it
  // leaves the room's call and stops following the room.
  function detachVoicePeer(roomId: string, peerId: string, transportId?: string): void {
    for (const connection of connections.values()) {
      if (connection.activeVoice?.roomId !== roomId || connection.activeVoice.peerId !== peerId) continue;
      if (transportId && connection.activeVoice.transportId !== transportId) continue;
      connection.activeVoice = null;
      connection.previewRoomIds.delete(roomId);
      unregisterConnectionForRoom(connection, roomId);
    }
  }

  /** The open sockets, the guests among them, and the account behind each signed-in one. */
  function stats(): { sockets: number; guests: number; accountIds: string[] } {
    let guests = 0;
    const accountIds: string[] = [];
    for (const connection of connections.values()) {
      if (connection.guest) guests += 1;
      if (connection.userId) accountIds.push(connection.userId);
    }
    return { sockets: connections.size, guests, accountIds };
  }

  function presenceSnapshot(roomId: string, room: PresenceRoster | undefined) {
    return buildRoomMembershipPresenceSnapshot(roomId, room, {
      userConnections,
      userPresenceStatuses,
      presenceRevision
    });
  }

  function touch(connection: WsConnection): void {
    connection.lastHeartbeatAt = Date.now();
  }

  // Sockets authenticated by account sessions that were just ended. Without a
  // hash list this selects every socket of the account (password replaced);
  // without an account id the hashes are matched across all signed-in sockets.
  function findAccountConnections(
    userId: string | null | undefined,
    tokenHashes: unknown[] | null = null
  ): WsConnection[] {
    const wanted = Array.isArray(tokenHashes) ? new Set(tokenHashes.filter(Boolean)) : null;
    const candidates = userId ? userConnections.get(userId) : wanted ? connections.values() : null;
    if (!candidates) return [];
    return [...candidates].filter(
      (connection) => !connection.guest && (!wanted || wanted.has(connection.authSessionHash))
    );
  }

  function closeConnections(
    targets: Iterable<WsConnection, unknown, unknown>,
    code: number = SESSION_ENDED_CLOSE_CODE,
    reason = 'Session revoked'
  ): void {
    for (const connection of targets) {
      try {
        connection.socket.close(code, reason);
      } catch {
        // The socket may already be gone; the registry entry still has to go.
      }
      removeConnection(connection);
    }
  }

  function pruneStale(now: number = Date.now()): void {
    const stale: WsConnection[] = [];
    // 5x keepalive: background tabs throttle timers, so a healthy client's
    // ping interval can stretch to ~60s; 3x (45s) would reap live tabs.
    for (const connection of connections.values()) {
      if (now - connection.lastHeartbeatAt > keepaliveMs * 5) stale.push(connection);
    }
    for (const connection of stale) {
      try {
        connection.socket.close(4000, 'Stale connection');
      } catch {
        // Ignore close failures during prune.
      }
      removeConnection(connection);
    }
  }

  return {
    addConnection,
    addGuestConnection,
    /** Every open socket, for shutdown. */
    allConnections: () => connections.values(),
    broadcastAccountEvent,
    closeConnections,
    connectionCount,
    detachVoicePeer,
    detachAccountRoom,
    findAccountConnections,
    isUserOnline,
    presenceSnapshot,
    removeConnection,
    registerConnectionForRoom,
    rejectGuestOverLimit,
    rejectOverLimit,
    roomDetailSubscribers,
    sendReady,
    sendToConnection,
    sendToUser,
    setUserPresenceStatus,
    stats,
    touch,
    pruneStale,
    unregisterConnectionForRoom,
    unregisterConnectionFromAllRooms
  };
}

export type ConnectionRegistry = ReturnType<typeof createConnectionRegistry>;

export { createConnectionRegistry };
