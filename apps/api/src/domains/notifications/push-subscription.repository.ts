import { sql, type Selectable } from 'kysely';
import type pg from 'pg';
import { isOneOf, isRecord } from '@voiceroom/shared/guards';
import { kyselyOn, type Database } from '../../platform/db/kysely.ts';
import { createRowId } from '../../platform/db/ids.ts';
import type { PushSubscriptions } from '../../platform/db/schema.ts';
import { classifyPlatform, PLATFORM_CLASSES } from '@voiceroom/shared/platform-class';
import type { PlatformClass } from '@voiceroom/shared/platform-class';
import type { PushLocaleIntent, PushRegistrationState } from '@voiceroom/shared/contracts/push-registration';
import { resolveLocale } from '@voiceroom/shared/localization';
import { DEFAULT_SESSION_TTL_MS } from '../account/user-records.ts';
import { lockKeys, lockXact } from '../../platform/db/locks.ts';

type Metadata = Record<string, unknown>;
export function subscriptionRegistration(record: PushSubscriptionRecord): PushRegistrationState {
  return {
    protocol: 1,
    locale: resolveLocale([], record.metadata.locale),
    version: typeof record.metadata.registrationVersion === 'string' ? record.metadata.registrationVersion : record.id
  };
}
export type PushSubscriptionRecord = {
  id: string;
  userId: string;
  endpoint: string;
  keys: { p256dh: string; auth: string };
  createdAt: number;
  lastSuccessAt: number | null;
  platformClass: PlatformClass;
  metadata: Metadata;
};

function mapSubscription(row: Selectable<PushSubscriptions>): PushSubscriptionRecord {
  return {
    id: row.id,
    userId: row.user_id,
    endpoint: row.endpoint,
    keys: { p256dh: row.p256dh, auth: row.auth },
    createdAt: row.created_at.getTime(),
    lastSuccessAt: row.last_success_at?.getTime() ?? null,
    platformClass: row.platform_class || PLATFORM_CLASSES.unknown,
    metadata: isRecord(row.metadata) ? row.metadata : {}
  };
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

const PLATFORM_SIGNAL_METADATA_KEYS = new Set([
  'desktopBridge',
  'maxTouchPoints',
  'platform',
  'platformClass',
  'userAgent',
  'userAgentData',
  'userAgentDataMobile'
]);

// Set by the server itself. `sessionId` is the public id of the session that
// registered the subscription; older rows have none until the browser
// registers again, which it does on every visit.
const SERVER_METADATA_KEYS = new Set(['locale', 'registrationVersion', 'sessionId']);

const boundSession = sql<string | null>`push_subscriptions.metadata->>'sessionId'`;

/**
 * Drops the account's subscriptions that no session left vouches for. Every
 * path that ends a session calls it after deleting the session. A row without
 * a known session goes too: it may be the revoked browser.
 */
export async function dropEndedSessionPushes(db: Database, userId: string): Promise<void> {
  await db
    .deleteFrom('push_subscriptions')
    .where('user_id', '=', userId)
    .where((eb) =>
      eb.not(
        eb.exists(
          eb
            .selectFrom('sessions')
            .select('sessions.id')
            .where('sessions.user_id', '=', userId)
            .where(sql<string>`sessions.public_id::text`, '=', boundSession)
        )
      )
    )
    .execute();
}

function sanitizeMetadata(metadata: unknown): Metadata {
  if (!isRecord(metadata)) return {};

  const sanitized: Metadata = {};
  for (const [key, value] of Object.entries(metadata)) {
    if (PLATFORM_SIGNAL_METADATA_KEYS.has(key) || SERVER_METADATA_KEYS.has(key)) continue;
    if (value === null || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
      sanitized[key] = value;
    }
  }
  return sanitized;
}

function sameMetadata(left: Metadata, right: Metadata): boolean {
  const ordered = (value: Metadata) => Object.entries(value).sort(([a], [b]) => a.localeCompare(b));
  return JSON.stringify(ordered(left)) === JSON.stringify(ordered(right));
}

function normalizePlatformClass(value: unknown): PlatformClass {
  return isOneOf(Object.values(PLATFORM_CLASSES), value) ? value : PLATFORM_CLASSES.unknown;
}

function resolvePlatformClass(metadata: Metadata | null | undefined): PlatformClass {
  const explicit = normalizePlatformClass(metadata?.platformClass);
  if (explicit !== PLATFORM_CLASSES.unknown || metadata?.platformClass === PLATFORM_CLASSES.unknown) return explicit;
  const touchPoints = metadata?.maxTouchPoints;

  return classifyPlatform({
    desktopBridge: metadata?.desktopBridge === true,
    userAgentDataMobile: typeof metadata?.userAgentDataMobile === 'boolean' ? metadata.userAgentDataMobile : undefined,
    userAgent: typeof metadata?.userAgent === 'string' ? metadata.userAgent : '',
    platform: typeof metadata?.platform === 'string' ? metadata.platform : '',
    maxTouchPoints: typeof touchPoints === 'number' && Number.isFinite(touchPoints) ? touchPoints : 0
  });
}

function createPushSubscriptionRepository({
  pool,
  maxSubscriptionsPerUser = 10
}: {
  pool: pg.Pool;
  maxSubscriptionsPerUser?: number;
}) {
  const db = kyselyOn(pool);
  const subscriptionLimit = Math.max(1, Math.floor(Number(maxSubscriptionsPerUser) || 10));

  // An endpoint moves to another user only when that user proves the same keys;
  // each user keeps their newest subscriptions up to the limit.
  async function register({
    userId,
    sessionId,
    subscription,
    metadata = {},
    localeState
  }: {
    userId: string;
    /** Public id of the caller's session; the subscription stops with it. */
    sessionId?: string;
    subscription?: { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } } | null;
    metadata?: Metadata;
    localeState?: PushLocaleIntent;
  }): Promise<
    | { status: 'subscribed'; subscription: PushSubscriptionRecord; registration: PushRegistrationState }
    | { status: 'locale_conflict'; registration: PushRegistrationState | null }
    | { status: 'conflict' | 'invalid_session' }
  > {
    const endpoint = text(subscription?.endpoint);
    const p256dh = text(subscription?.keys?.p256dh);
    const auth = text(subscription?.keys?.auth);
    if (!userId || !endpoint || !p256dh || !auth) return { status: 'conflict' };
    const platformClass = resolvePlatformClass(metadata);
    const safeMetadata = sanitizeMetadata(metadata);
    return db.transaction().execute(async (trx) => {
      await trx.selectFrom('users').select('id').where('id', '=', userId).forUpdate().execute();
      if (sessionId !== undefined) {
        // The share lock makes a concurrent revocation wait, so it sees this row.
        const session = await trx
          .selectFrom('sessions')
          .select('id')
          .where('public_id', '=', sessionId)
          .where('user_id', '=', userId)
          .where('expires_at', '>', new Date())
          .forKeyShare()
          .executeTakeFirst();
        if (!session) return { status: 'invalid_session' };
      }
      await lockXact(trx, lockKeys.pushTarget('web', endpoint));
      const current = await trx
        .selectFrom('push_subscriptions')
        .selectAll()
        .where('endpoint', '=', endpoint)
        .forUpdate()
        .executeTakeFirst();
      if (current && current.user_id !== userId && (current.p256dh !== p256dh || current.auth !== auth)) {
        return { status: 'conflict' };
      }
      const previous = current ? mapSubscription(current) : null;
      const state = previous ? subscriptionRegistration(previous) : null;
      if (
        localeState &&
        localeState.expectedVersion !== state?.version &&
        !(localeState.expectedVersion === null && !state)
      ) {
        return { status: 'locale_conflict', registration: state };
      }
      const locale = localeState?.locale ?? state?.locale ?? 'ru';
      const changed =
        !current ||
        current.user_id !== userId ||
        current.p256dh !== p256dh ||
        current.auth !== auth ||
        current.platform_class !== platformClass ||
        state?.locale !== locale ||
        previous?.metadata.sessionId !== sessionId ||
        !sameMetadata(sanitizeMetadata(previous?.metadata), safeMetadata);
      const version = changed ? createRowId() : (state?.version ?? createRowId());
      const values = {
        user_id: userId,
        p256dh,
        auth,
        created_at: sql<Date>`current_timestamp`,
        metadata: JSON.stringify({
          ...safeMetadata,
          locale,
          registrationVersion: version,
          ...(sessionId === undefined ? {} : { sessionId })
        }),
        platform_class: platformClass
      };
      const stored = current
        ? await trx
            .updateTable('push_subscriptions')
            .set(values)
            .where('id', '=', current.id)
            .returningAll()
            .executeTakeFirstOrThrow()
        : await trx
            .insertInto('push_subscriptions')
            .values({ id: createRowId(), endpoint, ...values })
            .returningAll()
            .executeTakeFirstOrThrow();
      await trx
        .deleteFrom('push_subscriptions')
        .where('id', 'in', (eb) =>
          eb
            .selectFrom('push_subscriptions')
            .select('id')
            .where('user_id', '=', userId)
            .orderBy(sql`CASE WHEN endpoint = ${endpoint} THEN 0 ELSE 1 END`)
            .orderBy('created_at', 'desc')
            .orderBy('id', 'desc')
            .offset(subscriptionLimit)
        )
        .execute();
      return {
        status: 'subscribed',
        subscription: mapSubscription(stored),
        registration: { protocol: 1, locale, version }
      };
    });
  }

  async function upsert(input: Parameters<typeof register>[0]): Promise<PushSubscriptionRecord | null> {
    const result = await register(input);
    return result.status === 'subscribed' ? result.subscription : null;
  }

  async function remove({ userId, endpoint }: { userId: string; endpoint: unknown }): Promise<boolean> {
    const result = await db
      .deleteFrom('push_subscriptions')
      .where('user_id', '=', userId)
      .where('endpoint', '=', text(endpoint))
      .executeTakeFirst();
    return result.numDeletedRows > 0n;
  }

  /**
   * With `registeredAt`, the `createdAt` a send was based on, the row stays if
   * the browser has registered since. Answers whether a row went.
   */
  async function removeByEndpoint(endpoint: string, registeredAt?: number): Promise<boolean> {
    let query = db.deleteFrom('push_subscriptions').where('endpoint', '=', endpoint);
    if (registeredAt !== undefined) {
      // `createdAt` keeps milliseconds, the column microseconds.
      query = query.where(sql<Date>`date_trunc('milliseconds', created_at)`, '=', new Date(registeredAt));
    }
    const result = await query.executeTakeFirst();
    return result.numDeletedRows > 0n;
  }

  /**
   * The account's subscriptions, without those whose session has ended or expired.
   * A row that names no session may belong to one revoked long ago, so it counts
   * only while a session as old as its last registration could still be alive.
   */
  async function listByUserId(userId: string, now: number = Date.now()): Promise<PushSubscriptionRecord[]> {
    const rows = await db
      .selectFrom('push_subscriptions')
      .selectAll()
      .where('user_id', '=', userId)
      .where((eb) =>
        eb.or([
          eb.and([eb(boundSession, 'is', null), eb('created_at', '>', new Date(now - DEFAULT_SESSION_TTL_MS))]),
          eb.exists(
            eb
              .selectFrom('sessions')
              .select('sessions.id')
              .where('sessions.user_id', '=', userId)
              .where('sessions.expires_at', '>', new Date(now))
              .where(sql<string>`sessions.public_id::text`, '=', boundSession)
          )
        ])
      )
      .orderBy('created_at')
      .execute();
    return rows.map(mapSubscription);
  }

  async function markSuccess(endpoint: string): Promise<void> {
    await db
      .updateTable('push_subscriptions')
      .set({ last_success_at: sql<Date>`current_timestamp` })
      .where('endpoint', '=', endpoint)
      .execute();
  }

  return { listByUserId, markSuccess, remove, removeByEndpoint, upsert, register };
}

export type PushSubscriptionRepository = ReturnType<typeof createPushSubscriptionRepository>;

export { createPushSubscriptionRepository };
