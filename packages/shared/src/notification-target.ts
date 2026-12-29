// Where a notification click may go. The service worker and the page both read
// the same shapes the push is built with (home, a direct message, a room, a
// room message, a private call) and drop anything else to home.

import { isRecord } from './guards.ts';
import { parseCallPushPayload, parsePushPayload } from './notifications.ts';
import { isUuid } from './validation.ts';

const ROOM_ID = /^[A-Za-z0-9_-]{3,48}$/;
const MESSAGE_ID = /^[A-Za-z0-9_-]{1,64}$/;
const USER_ID = /^[A-Za-z0-9_-]{1,36}$/;
const REQUEST_ID = /^[A-Za-z0-9_-]{1,80}$/;

export const NOTIFICATION_PROBE = 'voiceroom:notification-probe';
export const NOTIFICATION_PROBE_REPLY = 'voiceroom:notification-probe-reply';
export const NOTIFICATION_OPEN = 'voiceroom:notification-open';
export const NOTIFICATION_ACCEPTED = 'voiceroom:notification-accepted';

export type NotificationTarget =
  | { kind: 'home' }
  | { kind: 'dm'; peerId: string }
  | { kind: 'room'; roomId: string }
  | { kind: 'room-message'; roomId: string; messageId: string }
  | { kind: 'private-call'; callId: string };

export type NotificationProbe = {
  type: typeof NOTIFICATION_PROBE;
  requestId: string;
  target: NotificationTarget;
};

export type NotificationOpen = {
  type: typeof NOTIFICATION_OPEN;
  requestId: string;
  target: NotificationTarget;
};

const HOME: NotificationTarget = { kind: 'home' };

function requestId(value: unknown): string {
  return typeof value === 'string' && REQUEST_ID.test(value) ? value : '';
}

function userId(value: string | null): string {
  return value !== null && USER_ID.test(value) ? value : '';
}

/** The id in `/r/<id>`, or null when the path is not that shape. A bad escape is null. */
function roomIdFromPath(path: string): string | null {
  const match = /^\/r\/([^/]+)$/.exec(path);
  if (!match?.[1]) return null;
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return null;
  }
}

/** The app path a click may name. Anything else, including another site, is home. */
export function parseNotificationTarget(input: string, origin: string): NotificationTarget {
  let url: URL;
  let expected: URL;
  try {
    expected = new URL(origin);
    url = new URL(input || '/', expected);
  } catch {
    return HOME;
  }
  if (url.origin !== expected.origin) return HOME;
  const path = url.pathname.replace(/\/+$/, '') || '/';
  const keys = new Set<string>();
  url.searchParams.forEach((_value, key) => keys.add(key));
  // A friend's room invitation is /r/<id> with nothing else. A query would be a different address.
  const roomInPath = roomIdFromPath(path);
  if (roomInPath !== null) {
    if (keys.size === 0 && ROOM_ID.test(roomInPath)) return { kind: 'room', roomId: roomInPath };
    return HOME;
  }
  if (path !== '/' && path !== '/app') return HOME;
  const dm = userId(url.searchParams.get('dm'));
  const call = url.searchParams.get('call');
  const room = url.searchParams.get('room');
  const message = url.searchParams.get('message');
  if (keys.size === 0) return HOME;
  if (keys.size === 1 && keys.has('dm') && dm) return { kind: 'dm', peerId: dm };
  if (keys.size === 1 && keys.has('call') && call && isUuid(call)) return { kind: 'private-call', callId: call };
  if (
    keys.size === 2 &&
    keys.has('room') &&
    keys.has('message') &&
    room &&
    message &&
    ROOM_ID.test(room) &&
    MESSAGE_ID.test(message)
  ) {
    return { kind: 'room-message', roomId: room, messageId: message };
  }
  return HOME;
}

/** What a click on this push is allowed to open. A call never becomes a room. */
export function notificationTargetFromPush(data: unknown, origin: string): NotificationTarget {
  const call = parseCallPushPayload(data);
  const target = parseNotificationTarget(call?.url ?? parsePushPayload(data).url ?? '', origin);
  if (!call) return target;
  if (target.kind === 'private-call' && target.callId !== call.callId) return HOME;
  // A call never opens a room, including an invitation address carried by mistake.
  if (target.kind === 'room-message' || target.kind === 'room') return HOME;
  return target;
}

export function readNotificationTarget(value: unknown): NotificationTarget | null {
  if (!isRecord(value) || typeof value.kind !== 'string') return null;
  if (value.kind === 'home') return HOME;
  if (value.kind === 'dm' && typeof value.peerId === 'string' && USER_ID.test(value.peerId)) {
    return { kind: 'dm', peerId: value.peerId };
  }
  if (value.kind === 'room' && typeof value.roomId === 'string' && ROOM_ID.test(value.roomId)) {
    return { kind: 'room', roomId: value.roomId };
  }
  if (
    value.kind === 'room-message' &&
    typeof value.roomId === 'string' &&
    typeof value.messageId === 'string' &&
    ROOM_ID.test(value.roomId) &&
    MESSAGE_ID.test(value.messageId)
  ) {
    return { kind: 'room-message', roomId: value.roomId, messageId: value.messageId };
  }
  if (value.kind === 'private-call' && typeof value.callId === 'string' && isUuid(value.callId)) {
    return { kind: 'private-call', callId: value.callId };
  }
  return null;
}

export function readNotificationProbe(data: unknown): NotificationProbe | null {
  if (!isRecord(data) || data.type !== NOTIFICATION_PROBE) return null;
  const id = requestId(data.requestId);
  const target = readNotificationTarget(data.target);
  if (!id || !target) return null;
  return { type: NOTIFICATION_PROBE, requestId: id, target };
}

export function readNotificationOpen(data: unknown): NotificationOpen | null {
  if (!isRecord(data) || data.type !== NOTIFICATION_OPEN) return null;
  const id = requestId(data.requestId);
  const target = readNotificationTarget(data.target);
  if (!id || !target) return null;
  return { type: NOTIFICATION_OPEN, requestId: id, target };
}

export function readProbeReply(
  data: unknown,
  requestIdValue: string
): { inCall: boolean; canOpenWithoutLeaving: boolean } | null {
  if (!isRecord(data) || data.type !== NOTIFICATION_PROBE_REPLY || data.requestId !== requestIdValue) return null;
  if (typeof data.inCall !== 'boolean' || typeof data.canOpenWithoutLeaving !== 'boolean') return null;
  return { inCall: data.inCall, canOpenWithoutLeaving: data.canOpenWithoutLeaving };
}

export function isNotificationAccepted(data: unknown, requestIdValue: string): boolean {
  return isRecord(data) && data.type === NOTIFICATION_ACCEPTED && data.requestId === requestIdValue;
}

/** The user id a private-call lookup resolved, or '' when the answer is not one. */
export function peerFromCallLookup(result: unknown): string {
  if (!isRecord(result) || result.ok !== true || typeof result.peerUserId !== 'string') return '';
  return USER_ID.test(result.peerUserId) ? result.peerUserId : '';
}
