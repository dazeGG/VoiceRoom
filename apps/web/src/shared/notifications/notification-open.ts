// The page side of a notification click. The worker asks which window can open
// the target, then hands that target over. Accepting it does not route, join,
// or sign in: those happen afterwards, and a refusal there is not retried.

import { getActivePinia, type Pinia } from 'pinia';
import { watch } from 'vue';
import type { Router } from 'vue-router';
import { isRecord } from '@voiceroom/shared/guards';
import {
  NOTIFICATION_ACCEPTED,
  NOTIFICATION_PROBE_REPLY,
  readNotificationOpen,
  readNotificationProbe,
  type NotificationTarget
} from '@voiceroom/shared/notification-target';
import { useSessionStore } from '@/features/auth/session.store';
import { useCallActivityStore } from '@/shared/call-activity.store';
import { notificationPath } from '@/shared/notifications/notification-href';
import { resolveNotificationTarget } from '@/shared/notifications/resolve-notification-target';

export const NOTIFICATION_PENDING_MS = 120_000;
const RELOAD_SHIELD_MS = 1000;

type LobbyOpen = (target: NotificationTarget) => void;
/** Tells someone in a call that a message waits, with a way to open it. */
type OfferOpen = (open: () => void) => void;
type StandaloneRoom = { roomId: string; openChat: () => void };

let installed = false;
let router: Router | null = null;
let offerOpen: OfferOpen | null = null;
let pending: { target: NotificationTarget; at: number } | null = null;
let pendingTimer: ReturnType<typeof setTimeout> | undefined;
let lobbyOpen: LobbyOpen | null = null;
let standalone: StandaloneRoom | null = null;
let notificationNavigations = 0;
let reloadShieldUntil = 0;

function pinia(): Pinia | null {
  return getActivePinia() ?? null;
}

function inCall(): boolean {
  const active = pinia();
  return active ? useCallActivityStore(active).active : false;
}

/** The room of the live call, without constructing the voice stores a probe must not start. */
function voiceRoomId(): string | null {
  const active = pinia();
  if (!active) return null;
  const bag: unknown = active.state.value;
  const voice = isRecord(bag) ? bag['voice-session'] : null;
  const roomId = isRecord(voice) ? voice.roomId : null;
  return typeof roomId === 'string' && roomId ? roomId : null;
}

function currentRoomId(): string | null {
  return voiceRoomId() ?? standalone?.roomId ?? null;
}

/** A chunk-error reload would drop a call the notification was not allowed to end. */
export function notificationReloadAllowed(): boolean {
  if (notificationNavigations === 0 && Date.now() >= reloadShieldUntil) return true;
  return !inCall();
}

function shieldReload(): void {
  reloadShieldUntil = Date.now() + RELOAD_SHIELD_MS;
}

export async function navigateForNotification(appRouter: Router, href: string): Promise<void> {
  notificationNavigations += 1;
  shieldReload();
  try {
    await appRouter.push(href);
  } catch {
    // The page stays where it is. Reloading it is notificationReloadAllowed's choice.
  } finally {
    notificationNavigations -= 1;
  }
}

function notificationWindowCapability(target: NotificationTarget): {
  inCall: boolean;
  canOpenWithoutLeaving: boolean;
} {
  if (!inCall()) return { inCall: false, canOpenWithoutLeaving: true };
  // An invitation leaves the call unless this window is already in that room.
  if (target.kind === 'room') {
    return { inCall: true, canOpenWithoutLeaving: currentRoomId() === target.roomId };
  }
  // The lobby opens a chat beside an embedded call or a friend call. A standalone
  // room can open its own chat. Anything else would leave that call.
  if (lobbyOpen) return { inCall: true, canOpenWithoutLeaving: true };
  const sameRoom = Boolean(standalone && target.kind === 'room-message' && target.roomId === standalone.roomId);
  return { inCall: true, canOpenWithoutLeaving: sameRoom };
}

function clearPending(): void {
  pending = null;
  if (pendingTimer) clearTimeout(pendingTimer);
  pendingTimer = undefined;
}

function sessionUserId(): string | null | undefined {
  const active = pinia();
  if (!active) return undefined;
  const session = useSessionStore(active);
  if (!session.loaded) return undefined;
  return session.user?.id ?? null;
}

/** The address the router opens. A private call is resolved first, so it is never `?call=`. */
function navigateResolved(target: NotificationTarget): void {
  const appRouter = router;
  if (!appRouter) return;
  void (async () => {
    const resolved = await resolveNotificationTarget(target);
    await navigateForNotification(appRouter, notificationPath(resolved, location.origin));
  })();
}

function holdDuringCall(target: NotificationTarget): void {
  offerOpen?.(() => navigateResolved(target));
}

function applyStandalone(target: NotificationTarget): void {
  if (!standalone) return;
  if (target.kind === 'room' && target.roomId === (voiceRoomId() ?? standalone.roomId)) return;
  if (target.kind === 'room-message' && target.roomId === standalone.roomId) {
    standalone.openChat();
    return;
  }
  holdDuringCall(target);
}

function flush(): void {
  if (!pending) return;
  if (Date.now() - pending.at > NOTIFICATION_PENDING_MS) {
    clearPending();
    return;
  }
  const target = pending.target;
  if (standalone && !lobbyOpen) {
    // The room is already this call. Showing it must not navigate or rejoin.
    if (target.kind === 'room' && target.roomId === (voiceRoomId() ?? standalone.roomId)) {
      clearPending();
      return;
    }
    if (!inCall()) {
      if (!router) return;
      clearPending();
      navigateResolved(target);
      return;
    }
    clearPending();
    applyStandalone(target);
    return;
  }
  const signedIn = sessionUserId();
  // A guest has no lobby. The room address is one they can open; a chat waits for sign-in.
  if (signedIn === null && target.kind === 'room' && !inCall()) {
    if (!router) return;
    clearPending();
    navigateResolved(target);
    return;
  }
  if (typeof signedIn !== 'string' || !lobbyOpen) return;
  clearPending();
  try {
    lobbyOpen(target);
  } catch {
    // Accepted already. A guard that throws must not make the worker try again.
  }
}

function remember(target: NotificationTarget): void {
  clearPending();
  pending = { target, at: Date.now() };
  shieldReload();
  pendingTimer = setTimeout(() => {
    pending = null;
    pendingTimer = undefined;
  }, NOTIFICATION_PENDING_MS);
  flush();
}

function onWorkerMessage(event: MessageEvent<unknown>): void {
  if (event.origin !== location.origin) return;
  const { data } = event;
  const port = event.ports[0];
  if (!port) return;
  const probe = readNotificationProbe(data);
  if (probe) {
    const capability = notificationWindowCapability(probe.target);
    port.postMessage({ type: NOTIFICATION_PROBE_REPLY, requestId: probe.requestId, ...capability });
    return;
  }
  const open = readNotificationOpen(data);
  if (!open) return;
  // Before any router guard, lookup, or sign-in. The worker treats this as final.
  port.postMessage({ type: NOTIFICATION_ACCEPTED, requestId: open.requestId });
  remember(open.target);
}

export function installNotificationOpenListener(appRouter: Router, offer: OfferOpen): void {
  router = appRouter;
  offerOpen = offer;
  if (installed || !('serviceWorker' in navigator)) return;
  installed = true;
  navigator.serviceWorker.addEventListener('message', onWorkerMessage);
}

export function watchNotificationAccount(): () => void {
  const active = pinia();
  if (!active) return () => {};
  const session = useSessionStore(active);
  return watch(
    () => (session.loaded ? (session.user?.id ?? null) : undefined),
    (id, previous) => {
      if (previous && id !== previous) {
        clearPending();
        return;
      }
      // A guest session (null) still has to open a room invitation. Not loaded stays undefined.
      flush();
    }
  );
}

/** The lobby consumes the target with its own routing once it is on screen. */
export function bindLobbyNotifications(open: LobbyOpen): () => void {
  lobbyOpen = open;
  flush();
  return () => {
    if (lobbyOpen === open) lobbyOpen = null;
  };
}

/** A room page that is not the lobby: same-room chat stays, anything else waits. */
export function bindStandaloneRoom(roomId: string, openChat: () => void): () => void {
  standalone = { roomId, openChat };
  flush();
  return () => {
    if (standalone?.roomId === roomId) standalone = null;
  };
}
