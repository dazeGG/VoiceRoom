import type { StoredUser } from '../account/user-records.ts';
// A signed-in account's notification settings: per-conversation mutes,
// private notification text, do-not-disturb and presence status (one
// preference record), and the browser push subscriptions.

import type { AccountMessage } from '../../realtime/account-events.ts';
import type { Logger } from 'pino';
import { cleanPresenceStatus } from '@voiceroom/shared/validation';
import { isRecord, textOf } from '@voiceroom/shared/guards';
import type { PushConfig } from '@voiceroom/shared/contracts/notifications';
import { cleanPushEndpoint } from '../../lib/push-endpoint.ts';
import type { RateCheck } from '../../lib/rate-limit.ts';
import type { NotificationPreferencesRepository, PreferencesResult } from './notification-preferences.repository.ts';
import type { PushLocaleIntent, PushRegistrationState } from '@voiceroom/shared/contracts/push-registration';

export type NotificationPreferenceStore = Pick<
  NotificationPreferencesRepository,
  'getPreferences' | 'setDmMute' | 'setRoomMute' | 'setPrivateNotifications' | 'setDoNotDisturb' | 'setPresenceStatus'
>;

/** What any preference change answers: its status and the preferences after it. */
export type MutationResult = Awaited<
  ReturnType<NotificationPreferenceStore[Exclude<keyof NotificationPreferenceStore, 'getPreferences'>]>
>;

export interface PushSubscription {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}

export interface NotificationSettingsDeps {
  preferences(): NotificationPreferenceStore;
  pushes(): {
    register(input: {
      userId: string;
      sessionId: string;
      subscription: PushSubscription;
      metadata: { userAgent: string };
      localeState?: PushLocaleIntent;
    }): Promise<
      | { status: 'subscribed'; registration: PushRegistrationState }
      | { status: 'locale_conflict'; registration: PushRegistrationState | null }
      | { status: 'conflict' | 'invalid_session' }
    >;
    remove(input: { userId: string; endpoint: string }): Promise<unknown>;
  };
  pushConfig(): PushConfig;
  pushLimiter: RateCheck;
  /** Tells the account's sockets which presence to report to friends. */
  setPresence(userId: string, presenceStatus: string): void;
  notifyUser(userId: string, event: AccountMessage): void;
  broadcastProfileToFriends(user: StoredUser, log: Pick<Logger, 'error'> | undefined): Promise<void>;
}

type RateLimited = { status: 'rate_limited'; retryAfterSeconds: number };

export function cleanPushSubscription(value: unknown): PushSubscription | null {
  const raw = isRecord(value) ? value : {};
  const keys = isRecord(raw.keys) ? raw.keys : {};
  const endpoint = cleanPushEndpoint(raw.endpoint) || '';
  const p256dh = textOf(keys.p256dh).trim();
  const auth = textOf(keys.auth).trim();
  if (!endpoint || endpoint.length > 4096 || !p256dh || p256dh.length > 1024 || !auth || auth.length > 1024)
    return null;
  return { endpoint, keys: { p256dh, auth } };
}

export function createNotificationSettingsService(deps: NotificationSettingsDeps) {
  function rateLimited(userId: string): RateLimited | null {
    const rate = deps.pushLimiter.check(`push-subscription:${userId}`);
    return rate.allowed ? null : { status: 'rate_limited', retryAfterSeconds: rate.retryAfterSeconds };
  }

  // Do-not-disturb and presence are one status: DND is presence 'dnd'. After
  // either changes, the account's devices get the new preferences and its
  // friends the new status.
  async function publishPresence<Result extends PreferencesResult<string>>(
    user: StoredUser,
    result: Result,
    log?: Pick<Logger, 'error'>
  ): Promise<Result> {
    if (result.status !== 'updated') return result;
    const presenceStatus =
      cleanPresenceStatus(result.preferences.presenceStatus) || (result.preferences.doNotDisturb ? 'dnd' : 'online');
    const preferences = { ...result.preferences, doNotDisturb: presenceStatus === 'dnd', presenceStatus };
    deps.setPresence(user.id, presenceStatus);
    deps.notifyUser(user.id, { type: 'notification-settings-updated', preferences });
    await deps.broadcastProfileToFriends({ ...user, doNotDisturb: presenceStatus === 'dnd', presenceStatus }, log);
    return { ...result, preferences };
  }

  return {
    preferences: (userId: string) => deps.preferences().getPreferences(userId),
    setDmMute: (userId: string, peerUserId: string, muted: boolean) =>
      deps.preferences().setDmMute({ userId, peerUserId, muted }),
    setRoomMute: (userId: string, roomId: string, muted: boolean) =>
      deps.preferences().setRoomMute({ userId, roomId, muted }),
    setPrivateNotifications: (userId: string, privateNotifications: boolean) =>
      deps.preferences().setPrivateNotifications({ userId, privateNotifications }),

    async setDoNotDisturb(user: StoredUser, doNotDisturb: boolean, log?: Pick<Logger, 'error'>) {
      return publishPresence(user, await deps.preferences().setDoNotDisturb({ userId: user.id, doNotDisturb }), log);
    },

    async setPresenceStatus(user: StoredUser, presenceStatus: string, automatic: boolean, log?: Pick<Logger, 'error'>) {
      return publishPresence(
        user,
        await deps.preferences().setPresenceStatus({ automatic, userId: user.id, presenceStatus }),
        log
      );
    },

    pushConfig: () => deps.pushConfig(),

    async subscribe(
      { userId, sessionId }: { userId: string; sessionId: string },
      rawSubscription: unknown,
      userAgent: string,
      localeState?: PushLocaleIntent
    ): Promise<
      | RateLimited
      | { status: 'disabled' | 'invalid' | 'conflict' | 'invalid_session' }
      | { status: 'subscribed'; registration: PushRegistrationState }
      | { status: 'locale_conflict'; registration: PushRegistrationState | null }
    > {
      if (!deps.pushConfig().enabled) return { status: 'disabled' };
      const subscription = cleanPushSubscription(rawSubscription);
      if (!subscription) return { status: 'invalid' };
      const limited = rateLimited(userId);
      if (limited) return limited;
      return deps.pushes().register({
        userId,
        sessionId,
        subscription,
        metadata: { userAgent: userAgent.slice(0, 512) },
        ...(localeState ? { localeState } : {})
      });
    },

    async unsubscribe(userId: string, rawEndpoint: unknown): Promise<RateLimited | { status: 'invalid' | 'removed' }> {
      const endpoint = cleanPushEndpoint(rawEndpoint) || '';
      if (!endpoint) return { status: 'invalid' };
      const limited = rateLimited(userId);
      if (limited) return limited;
      await deps.pushes().remove({ userId, endpoint });
      return { status: 'removed' };
    }
  };
}

export type NotificationSettingsService = ReturnType<typeof createNotificationSettingsService>;
