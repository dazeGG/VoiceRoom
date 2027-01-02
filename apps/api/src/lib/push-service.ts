import { setTimeout as sleep } from 'node:timers/promises';
import webPush from 'web-push';
import { cleanPushEndpoint, describePushEndpoint, isApplePushEndpoint } from './push-endpoint.ts';
import { LOG_EVENTS } from './log-events.ts';
import { createLogger } from './logger.ts';
import { readPushConfig, type PushConfig } from '../app/config.ts';
import { fieldOf } from '../platform/record.ts';
import { isRecord } from '@voiceroom/shared/guards';
import { localizeNotificationPayload } from '@voiceroom/shared/notification-text';

type Env = NodeJS.ProcessEnv;
type PushLogger = { info?(...args: unknown[]): void; warn(...args: unknown[]): void };
type StoredSubscription = {
  endpoint: string;
  keys: { p256dh: string; auth: string };
  metadata?: Record<string, unknown>;
  /** When the browser last registered it; every registration renews this. */
  createdAt?: number;
};

/**
 * A push service has been seen to answer 404 or 410 for a subscription it had
 * only just issued, so one registered less than this long ago is not removed.
 */
const RECENT_REGISTRATION_MS = 10 * 60 * 1000;
/** The pauses before each new try of a push refused that way. */
const RECENT_RETRY_DELAYS_MS = [1_000, 4_000, 10_000];

export interface PushSubscriptionStore {
  listByUserId(userId: string): Promise<StoredSubscription[]>;
  /**
   * With `registeredAt`, removes the row only while it still holds that
   * registration. Answers `false` when it removed nothing.
   */
  removeByEndpoint(endpoint: string, registeredAt?: number): Promise<unknown>;
  markSuccess(endpoint: string): Promise<unknown>;
}

export interface WebPushClient {
  setVapidDetails(subject: string, publicKey: string, privateKey: string): void;
  sendNotification(
    subscription: { endpoint: string; keys: StoredSubscription['keys'] },
    payload: string,
    options?: { TTL: number }
  ): Promise<unknown>;
}

export type PushContext = { expiresAt?: unknown; ttl?: unknown; strictFailures?: boolean; [key: string]: unknown };
export type PushPreferences =
  { doNotDisturb?: boolean; mutedPeerIds?: string[]; mutedRoomIds?: string[] } | null | undefined;

/** The most plaintext an encrypted Web Push message holds, in UTF-8 bytes. */
const WEB_PUSH_MAX_BYTES = 3993;

// The sender only picks the icon, so it must not be what makes a push too large to send.
function pushBody(payload: unknown): string {
  const body = JSON.stringify(payload);
  if (Buffer.byteLength(body) <= WEB_PUSH_MAX_BYTES || !isRecord(payload)) return body;
  const { sender: _sender, ...rest } = payload;
  return JSON.stringify(rest);
}

// A name or code is logged as text; anything that is not a string or a number is left out.
function errorText(value: unknown, fallback: string): string {
  return (typeof value === 'string' || typeof value === 'number') && value ? String(value) : fallback;
}

function describePushError(error: unknown): { errorName: string; errorCode: string; statusCode: number | undefined } {
  const statusCode = fieldOf(error, 'statusCode');
  return {
    errorName: errorText(fieldOf(error, 'name'), 'Error').slice(0, 80),
    errorCode: errorText(fieldOf(error, 'code'), '').slice(0, 80),
    statusCode: typeof statusCode === 'number' && Number.isInteger(statusCode) ? statusCode : undefined
  };
}

function isGone(statusCode: unknown): boolean {
  return statusCode === 404 || statusCode === 410;
}

function shouldDeliverPush(
  preferences: PushPreferences,
  { peerUserId, roomId }: { peerUserId?: string; roomId?: string } = {}
): boolean {
  if (preferences?.doNotDisturb) return false;
  if (peerUserId && preferences?.mutedPeerIds?.includes(peerUserId)) return false;
  if (roomId && preferences?.mutedRoomIds?.includes(roomId)) return false;
  return true;
}

function resolvePushTtl(
  { expiresAt, ttl }: { expiresAt?: unknown; ttl?: unknown } = {},
  now: number = Date.now()
): number | null | undefined {
  let resolvedTtl = typeof ttl === 'number' && Number.isFinite(ttl) ? Math.max(0, Math.floor(ttl)) : undefined;
  if (typeof expiresAt === 'number' && Number.isFinite(expiresAt)) {
    const remainingTtl = Math.ceil((expiresAt - now) / 1000);
    if (remainingTtl <= 0) return null;
    resolvedTtl = resolvedTtl === undefined ? remainingTtl : Math.min(resolvedTtl, remainingTtl);
  }
  return resolvedTtl;
}

function createPushService({
  store,
  env = process.env,
  config = readPushConfig(env),
  client = webPush,
  logger = createLogger({ name: 'api' }),
  now = Date.now,
  // Unreferenced: a pending retry does not hold up a shutdown.
  wait = (ms: number) => sleep(ms, undefined, { ref: false })
}: {
  store?: PushSubscriptionStore | undefined;
  env?: Env | undefined;
  /** The VAPID settings; read from env when not given. */
  config?: PushConfig | undefined;
  client?: WebPushClient | undefined;
  logger?: PushLogger | undefined;
  now?: () => number;
  wait?: (ms: number) => Promise<unknown>;
} = {}) {
  if (config.enabled) client.setVapidDetails(config.subject, config.vapidPublicKey, config.privateKey);

  function transmit(
    endpoint: string,
    subscription: StoredSubscription,
    payload: unknown,
    ttl: number | undefined
  ): Promise<unknown> {
    return client.sendNotification(
      { endpoint, keys: subscription.keys },
      pushBody(localizeNotificationPayload(payload, subscription.metadata?.locale)),
      typeof ttl === 'number' && Number.isFinite(ttl) ? { TTL: Math.max(0, Math.floor(ttl)) } : undefined
    );
  }

  function describeSubscription(endpoint: string, createdAt: number | undefined) {
    return {
      ...describePushEndpoint(endpoint),
      ...(createdAt === undefined ? {} : { subscriptionAgeMs: now() - createdAt })
    };
  }

  function logSendFailure(endpoint: string, error: unknown): void {
    logger.warn(
      { evt: LOG_EVENTS.PUSH_SEND_FAILED, ...describePushError(error), ...describePushEndpoint(endpoint) },
      'push delivery failed'
    );
  }

  function logKeptRecent(endpoint: string, createdAt: number | undefined, statusCode: unknown, attempt: number) {
    logger.warn(
      {
        evt: LOG_EVENTS.PUSH_SUBSCRIPTION_KEPT,
        reason: 'recent',
        statusCode,
        attempt,
        ...describeSubscription(endpoint, createdAt)
      },
      'kept a recently registered push subscription the push service refused'
    );
  }

  /** Removes a subscription and answers how many rows that took: 0 or 1. */
  async function prune(
    store: PushSubscriptionStore,
    endpoint: string,
    reason: 'invalid' | 'expired',
    { createdAt, statusCode }: { createdAt: number | undefined; statusCode?: unknown }
  ): Promise<number> {
    const details = {
      ...(statusCode === undefined ? {} : { statusCode }),
      ...describeSubscription(endpoint, createdAt)
    };
    try {
      // An invalid endpoint goes whatever its registration; a refused one only as it was when sent to.
      const outcome = await store.removeByEndpoint(endpoint, reason === 'expired' ? createdAt : undefined);
      if (outcome === false) {
        logger.info?.(
          { evt: LOG_EVENTS.PUSH_SUBSCRIPTION_KEPT, reason: 'changed', ...details },
          'push subscription was registered again or is already gone'
        );
        return 0;
      }
      logger.info?.({ evt: LOG_EVENTS.PUSH_SUBSCRIPTION_PRUNED, reason, ...details }, 'push subscription removed');
      return 1;
    } catch (cleanupError) {
      logger.warn(
        {
          evt: LOG_EVENTS.PUSH_SUBSCRIPTION_PRUNE_FAILED,
          reason,
          ...describePushError(cleanupError),
          ...describePushEndpoint(endpoint)
        },
        reason === 'invalid'
          ? 'failed to remove an invalid push subscription'
          : 'failed to remove an expired push subscription'
      );
      return 0;
    }
  }

  /**
   * Tries a push again after a recent subscription refused it. It runs on its
   * own, so it never rejects, and it never removes the subscription: a send
   * after the recent period does that.
   */
  async function retryRecent(
    store: PushSubscriptionStore,
    userId: string,
    endpoint: string,
    payload: unknown,
    deadline: number
  ): Promise<void> {
    for (const [index, pause] of RECENT_RETRY_DELAYS_MS.entries()) {
      if (now() + pause >= deadline) return;
      await wait(pause);
      if (now() >= deadline) return;
      let createdAt: number | undefined;
      let delivered = false;
      try {
        // Read again: the session may have ended or the browser registered anew during the pause.
        const subscription = (await store.listByUserId(userId)).find(
          (candidate) => cleanPushEndpoint(candidate.endpoint) === endpoint
        );
        if (!subscription) return;
        createdAt = subscription.createdAt;
        const ttl = Number.isFinite(deadline) ? Math.ceil((deadline - now()) / 1000) : undefined;
        await transmit(endpoint, subscription, payload, ttl);
        delivered = true;
        await store.markSuccess(endpoint);
      } catch (error) {
        const statusCode = fieldOf(error, 'statusCode');
        if (isGone(statusCode)) logKeptRecent(endpoint, createdAt, statusCode, index + 2);
        else logSendFailure(endpoint, error);
      }
      // A failed success mark must not send the push again.
      if (delivered) return;
    }
  }

  async function sendToUser(
    userId: string,
    payload: unknown,
    context: PushContext = {}
  ): Promise<{ enabled: boolean; sent: number; removed: number }> {
    if (!config.enabled || !userId) return { enabled: config.enabled, sent: 0, removed: 0 };
    const startedAt = now();
    const ttl = resolvePushTtl(context, startedAt);
    if (ttl === null) return { enabled: true, sent: 0, removed: 0 };
    // No retry goes out after the push has expired.
    const deadline = Math.min(
      ttl === undefined ? Infinity : startedAt + ttl * 1000,
      typeof context.expiresAt === 'number' && Number.isFinite(context.expiresAt) ? context.expiresAt : Infinity
    );
    let subscriptions: StoredSubscription[];
    try {
      if (!store) throw new Error('No push subscription store is installed');
      subscriptions = await store.listByUserId(userId);
    } catch (error) {
      logger.warn(
        { evt: LOG_EVENTS.PUSH_SUBSCRIPTION_LOAD_FAILED, err: error, userId },
        'failed to load push subscriptions'
      );
      if (context.strictFailures) throw error;
      return { enabled: true, sent: 0, removed: 0 };
    }
    let sent = 0;
    let removed = 0;
    const failures: unknown[] = [];
    // Safari drops a subscription whose pushes show nothing, and call.state only closes a notification.
    const silent = fieldOf(payload, 'type') === 'call.state';
    await Promise.all(
      subscriptions.map(async (subscription) => {
        const endpoint = cleanPushEndpoint(subscription.endpoint);
        const { createdAt } = subscription;
        if (!endpoint) {
          const count = await prune(store, subscription.endpoint, 'invalid', { createdAt });
          removed += count;
          return;
        }
        if (silent && isApplePushEndpoint(endpoint)) return;
        try {
          await transmit(endpoint, subscription, payload, ttl);
          sent += 1;
          await store.markSuccess(endpoint);
        } catch (error) {
          const statusCode = fieldOf(error, 'statusCode');
          if (!isGone(statusCode)) {
            logSendFailure(endpoint, error);
            failures.push(error);
          } else if (createdAt !== undefined && now() - createdAt < RECENT_REGISTRATION_MS) {
            // Not a failure, so no job is retried and no other device is pushed twice.
            // Not awaited either: the caller does not wait out the pauses.
            logKeptRecent(endpoint, createdAt, statusCode, 1);
            void retryRecent(store, userId, endpoint, payload, deadline);
          } else {
            const count = await prune(store, endpoint, 'expired', { createdAt, statusCode });
            removed += count;
          }
        }
      })
    );
    if (context.strictFailures && failures.length > 0) {
      throw new AggregateError(failures, 'Push provider delivery failed');
    }
    return { enabled: true, sent, removed };
  }

  return {
    config: { enabled: config.enabled, vapidPublicKey: config.enabled ? config.vapidPublicKey : '' },
    sendToUser
  };
}

export type PushService = ReturnType<typeof createPushService>;
export type { PushConfig };

export { createPushService, readPushConfig, resolvePushTtl, shouldDeliverPush };
