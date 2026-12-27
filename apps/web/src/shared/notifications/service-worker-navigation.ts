// A notification click asks an open app window to open the target itself.
// client.navigate() would load the document again and drop a call in progress.

import { isWebAppPage } from '../app-home';
import { notificationHref } from './notification-href';
import {
  isNotificationAccepted,
  NOTIFICATION_OPEN,
  NOTIFICATION_PROBE,
  notificationTargetFromPush,
  peerFromCallLookup,
  readProbeReply,
  type NotificationTarget
} from '@voiceroom/shared/notification-target';

const SELECTION_MS = 500;
const LOOKUP_MS = 500;

type Capability = { inCall: boolean; canOpenWithoutLeaving: boolean };

function requestId(): string {
  return crypto.randomUUID();
}

function isAppWindow(client: Client, origin: string): client is WindowClient {
  if (client.frameType === 'nested') return false;
  try {
    const url = new URL(client.url);
    return url.origin === origin && isWebAppPage(url);
  } catch {
    return false;
  }
}

function rank(client: WindowClient, capability: Capability | undefined): number {
  if (!capability) return 4;
  if (capability.inCall && capability.canOpenWithoutLeaving) return 0;
  if (client.focused) return 1;
  if (client.visibilityState === 'visible') return 2;
  return 3;
}

function focusWindow(client: WindowClient): void {
  void Promise.resolve()
    .then(() => client.focus())
    .catch(() => {});
}

/** Asks every app window; the first reply for each, or the deadline, wins. */
async function chooseWindow(
  clients: Clients,
  origin: string,
  target: NotificationTarget
): Promise<WindowClient | null> {
  const windows = (await clients.matchAll({ type: 'window', includeUncontrolled: true })).filter((client) =>
    isAppWindow(client, origin)
  );
  if (windows.length === 0) return null;
  const id = requestId();
  const replies = new Map<WindowClient, Capability>();
  const ports: MessagePort[] = [];
  let settled = false;
  await new Promise<void>((resolve) => {
    const finish = (): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(finish, SELECTION_MS);
    let waiting = windows.length;
    const oneSettled = (): void => {
      waiting -= 1;
      if (waiting <= 0) finish();
    };
    for (const client of windows) {
      const channel = new MessageChannel();
      ports.push(channel.port1);
      channel.port1.onmessage = (event: MessageEvent<unknown>) => {
        if (settled || replies.has(client)) return;
        const reply = readProbeReply(event.data, id);
        if (!reply) return;
        replies.set(client, reply);
        oneSettled();
      };
      try {
        client.postMessage({ type: NOTIFICATION_PROBE, requestId: id, target }, [channel.port2]);
      } catch {
        oneSettled();
      }
    }
  });
  for (const port of ports) port.close();
  let chosen: WindowClient | null = null;
  let best = 4;
  for (const client of windows) {
    const score = rank(client, replies.get(client));
    if (score < best) {
      best = score;
      chosen = client;
    }
  }
  return chosen;
}

/** The page accepts before it routes. No acceptance means this window cannot take it. */
function deliver(client: WindowClient, target: NotificationTarget): Promise<boolean> {
  const id = requestId();
  return new Promise((resolve) => {
    const channel = new MessageChannel();
    let settled = false;
    const finish = (accepted: boolean): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      channel.port1.close();
      resolve(accepted);
    };
    const timer = setTimeout(() => finish(false), SELECTION_MS);
    channel.port1.onmessage = (event: MessageEvent<unknown>) => {
      if (isNotificationAccepted(event.data, id)) finish(true);
    };
    try {
      client.postMessage({ type: NOTIFICATION_OPEN, requestId: id, target }, [channel.port2]);
    } catch {
      finish(false);
    }
  });
}

/** Bounded: a slow lookup must not hold the click until the browser drops it. */
async function resolvePrivateCall(callId: string): Promise<NotificationTarget> {
  const controller = new AbortController();
  const abortTimer = setTimeout(() => controller.abort(), LOOKUP_MS);
  let raceTimer: ReturnType<typeof setTimeout> | undefined;
  const request = fetch(`/api/call-rings/notification/${encodeURIComponent(callId)}`, {
    cache: 'no-store',
    signal: controller.signal
  }).then(
    (response) => response,
    () => null
  );
  try {
    const response = await Promise.race([
      request,
      new Promise<null>((resolve) => {
        raceTimer = setTimeout(() => resolve(null), LOOKUP_MS);
      })
    ]);
    if (!response?.ok) return { kind: 'home' };
    const result: unknown = await response.json();
    const peerId = peerFromCallLookup(result);
    return peerId ? { kind: 'dm', peerId } : { kind: 'home' };
  } catch {
    return { kind: 'home' };
  } finally {
    clearTimeout(abortTimer);
    clearTimeout(raceTimer);
    controller.abort();
  }
}

async function openFresh(clients: Clients, origin: string, target: NotificationTarget): Promise<void> {
  const resolved = target.kind === 'private-call' ? await resolvePrivateCall(target.callId) : target;
  try {
    await clients.openWindow(notificationHref(resolved, origin));
  } catch {
    // The browser refused a new window. The click has nowhere else to go.
  }
}

export async function openNotificationClick(data: unknown, clients: Clients, origin: string): Promise<void> {
  const target = notificationTargetFromPush(data, origin);
  const chosen = await chooseWindow(clients, origin, target);
  if (!chosen) {
    await openFresh(clients, origin, target);
    return;
  }
  focusWindow(chosen);
  const accepted = await deliver(chosen, target);
  if (!accepted) await openFresh(clients, origin, target);
}
