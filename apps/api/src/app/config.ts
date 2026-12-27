// Everything the API reads from its environment, in one place and read once
// at start-up. Names match the variables; the comments say why a default is
// what it is.

import crypto from 'node:crypto';
import { normalizeAndroidVersion } from '@voiceroom/shared/client-version';
import type { NativeVoiceStage } from '@voiceroom/shared/contracts/admission';
import { SESSION_ENDED_CLOSE_CODE } from '@voiceroom/shared/realtime';
import { cleanLiveKitUrl } from '@voiceroom/shared/validation';
import { normalizeLiveKitRoomPrefix } from '../domains/admission/livekit-token-binding.mts';
import { readEnvBool, readEnvInt, readMessageDeliveryMode, readUploadsDir } from '../lib/config.ts';
export { readDatabaseConfig } from '../lib/config.ts';

type Env = Record<string, string | undefined>;

export function readPersonalOwnerConfig(env: Env = process.env): { origin: string; ownerFile: string } {
  const parsed = URL.parse(env.PERSONAL_ORIGIN || '');
  if (
    !parsed ||
    !['http:', 'https:'].includes(parsed.protocol) ||
    parsed.username ||
    parsed.password ||
    parsed.pathname !== '/' ||
    parsed.search ||
    parsed.hash
  ) {
    throw new Error('PERSONAL_ORIGIN must be an HTTP(S) origin');
  }
  return { origin: parsed.origin, ownerFile: env.PERSONAL_OWNER_FILE?.trim() || '/data/owner/secret' };
}

/** The origin of a URL ("https://voiceroom.ru"), or an empty string for anything that is not one. */
function cleanOrigin(value: string | undefined): string {
  try {
    return value ? new URL(value).origin : '';
  } catch {
    return '';
  }
}

export const DEFAULT_REALTIME_RECONNECT_LEASE_MS = 30000;

export function readNativeRawVideoEnabled(env: Env): boolean {
  return env.NATIVE_VOICE_EXPERIMENTAL_RAW_VIDEO === '1' && env.NATIVE_VOICE_MIXED_V1 === '1';
}

export function readNativeVoicePolicy(env: Env, maxRoomPeers: number) {
  const configured = env.NATIVE_VOICE_STAGE;
  const stage: NativeVoiceStage = configured === 'internal-join' || configured === 'receive' ? configured : 'off';
  const defaultPercent = readEnvInt('NATIVE_VOICE_DEFAULT_PERCENT', 0, 0, env);
  if (defaultPercent > 100) throw new Error('NATIVE_VOICE_DEFAULT_PERCENT must be at most 100');
  // Leave at least two reconnect slots within the configured SFU ceiling.
  const physicalSlots = readEnvInt('LIVEKIT_MAX_PARTICIPANTS', 24, 0, env) || 24;
  const cap =
    stage === 'off'
      ? 0
      : Math.min(
          readEnvInt('NATIVE_VOICE_MAX_COMPANIONS_PER_ROOM', 2, 0, env),
          Math.max(0, physicalSlots - maxRoomPeers - 2)
        );
  return {
    stage,
    cap,
    defaultPercent,
    accounts: new Set(
      (env.NATIVE_VOICE_ACCOUNT_IDS ?? '')
        .split(',')
        .map((id) => id.trim())
        .filter(Boolean)
    )
  } as const;
}

export function readLiveKitGateConfig(env: Env = process.env) {
  const secondary = readLiveKitSecondaryConfig(env);
  return {
    apiKey: (env.LIVEKIT_API_KEY || '').trim(),
    apiSecret: (env.LIVEKIT_API_SECRET || '').trim(),
    gatePath: env.LIVEKIT_GATE_PATH || '/rtc',
    roomPrefix: normalizeLiveKitRoomPrefix(env.LIVEKIT_ROOM_PREFIX),
    secret: env.LIVEKIT_GATE_SECRET,
    upstreamUrl: env.LIVEKIT_INTERNAL_URL || 'ws://127.0.0.1:7880',
    secondaryUpstreamUrl: secondary?.url,
    secondaryApiKey: secondary?.apiKey,
    secondaryApiSecret: secondary?.apiSecret,
    port: Number(env.LIVEKIT_GATE_PORT || 3080),
    host: env.LIVEKIT_GATE_HOST || '0.0.0.0',
    superviseWidgets: readEnvBool('LIVEKIT_GATE_WIDGET_SUPERVISION', true, env)
  };
}

export function readLiveKitSecondaryConfig(env: Env = process.env) {
  const rawUrl = (env.LIVEKIT_SECONDARY_INTERNAL_URL || '').trim();
  const apiKey = (env.LIVEKIT_SECONDARY_API_KEY || '').trim();
  const apiSecret = (env.LIVEKIT_SECONDARY_API_SECRET || '').trim();
  if (!rawUrl && !apiKey && !apiSecret) return null;

  const url = URL.parse(rawUrl);
  if (url?.protocol !== 'ws:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error('LIVEKIT_SECONDARY_INTERNAL_URL must be an internal ws:// origin');
  }
  if (!apiKey || !apiSecret || apiKey === env.LIVEKIT_API_KEY?.trim() || apiSecret === env.LIVEKIT_API_SECRET?.trim()) {
    throw new Error('The secondary LiveKit node requires its own API key and secret');
  }
  return { url: url.origin, apiKey, apiSecret };
}

export type LiveKitPublicProbe = { region: 'spb' | 'moscow'; stunUrl: string };

function readStunUrl(raw: string | undefined, name: string): string | null {
  const value = (raw || '').trim();
  if (!value) return null;
  const hierarchical = value.startsWith('stun://') ? value : value.replace(/^stun:/, 'stun://');
  const url = URL.parse(hierarchical);
  const port = Number(url?.port);
  if (
    !url ||
    url.protocol !== 'stun:' ||
    url.username ||
    url.password ||
    !url.hostname ||
    url.search ||
    url.hash ||
    (url.pathname !== '' && url.pathname !== '/') ||
    !Number.isInteger(port) ||
    port < 1 ||
    port > 65535
  ) {
    throw new Error(`${name} must be a stun: host and port`);
  }
  const host = url.hostname.includes(':') ? `[${url.hostname}]` : url.hostname;
  return `stun:${host}:${port}`;
}

/** Public STUN addresses the browser uses to measure a region. Absent until configured. */
export function readLiveKitPublicProbes(env: Env = process.env): LiveKitPublicProbe[] {
  const probes: LiveKitPublicProbe[] = [];
  const primary = readStunUrl(env.LIVEKIT_PUBLIC_STUN_URL, 'LIVEKIT_PUBLIC_STUN_URL');
  if (primary) probes.push({ region: 'spb', stunUrl: primary });
  const secondary = readStunUrl(env.LIVEKIT_SECONDARY_PUBLIC_STUN_URL, 'LIVEKIT_SECONDARY_PUBLIC_STUN_URL');
  if (secondary && readLiveKitSecondaryConfig(env)) probes.push({ region: 'moscow', stunUrl: secondary });
  return probes;
}

export function resolveRealtimeReconnectLeaseMs(env: Env = process.env): number {
  const value = Number(env.REALTIME_RECONNECT_LEASE_MS);
  return Number.isInteger(value) && value >= 1000 && value <= 120000 ? value : DEFAULT_REALTIME_RECONNECT_LEASE_MS;
}

/** The deployment the process runs in (NODE_ENV), empty when unset. */
export function readNodeEnv(env: Env = process.env): string {
  return env.NODE_ENV || '';
}

/**
 * NEW_YEAR_FORCE=1 forces the New Year hat season on so the hats can be tried
 * before 15 December. Production ignores it: a deployed API keeps the real window.
 */
export function readNewYearForce(env: Env = process.env): boolean {
  return env.NODE_ENV !== 'production' && readEnvBool('NEW_YEAR_FORCE', false, env);
}

/**
 * NEW_YEAR_FORCE_MIDNIGHT=1, together with NEW_YEAR_FORCE=1, makes every moment part of the
 * midnight hat window, so the minute check grants it. Production ignores it like the first switch.
 */
export function readNewYearForceMidnight(env: Env = process.env): boolean {
  return readNewYearForce(env) && readEnvBool('NEW_YEAR_FORCE_MIDNIGHT', false, env);
}

/** What every logger of the process is built with. */
export function readLogConfig(env: Env = process.env): { level: string; environment: string } {
  const configured = (env.LOG_LEVEL || '').trim();
  return {
    level: configured || (env.NODE_ENV === 'production' ? 'info' : 'silent'),
    environment: env.NODE_ENV || 'development'
  };
}

/** LiveKit's Prometheus endpoint for the admin panel's media numbers; empty unless an http(s) URL. */
export function readLiveKitMetricsUrl(
  env: Env = process.env,
  name: 'LIVEKIT_METRICS_URL' | 'LIVEKIT_SECONDARY_METRICS_URL' = 'LIVEKIT_METRICS_URL'
): string {
  const value = (env[name] || '').trim();
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : '';
  } catch {
    return '';
  }
}

/** Web push: on only with the full VAPID key pair and a subject. */
export type PushConfig = { enabled: boolean; vapidPublicKey: string; privateKey: string; subject: string };

export function readPushConfig(env: Env = process.env): PushConfig {
  const vapidPublicKey = String(env.VAPID_PUBLIC_KEY || '').trim();
  const privateKey = String(env.VAPID_PRIVATE_KEY || '').trim();
  const subject = String(env.VAPID_SUBJECT || '').trim();
  return {
    enabled: Boolean(vapidPublicKey && privateKey && subject),
    vapidPublicKey,
    privateKey,
    subject
  };
}

/** Push to the Android app through RuStore: on only with both the project id and its service token. */
export type RuStorePushConfig = { enabled: boolean; projectId: string; serviceToken: string };

export function readRuStorePushConfig(env: Env = process.env): RuStorePushConfig {
  const projectId = String(env.RUSTORE_PUSH_PROJECT_ID || '').trim();
  const serviceToken = String(env.RUSTORE_PUSH_SERVICE_TOKEN || '').trim();
  return { enabled: Boolean(projectId && serviceToken), projectId, serviceToken };
}

// The oldest Android app version the server still serves (`x.y.z`); empty sets
// no bound. A malformed value stops the process at start instead of silently
// refusing nothing.
function readAndroidMinVersion(env: Env, key = 'ANDROID_MIN_VERSION'): string {
  const value = String(env[key] || '').trim();
  if (value && !normalizeAndroidVersion(value)) throw new Error(`${key} must be a version like 1.2.0`);
  return value;
}

/** What the process entry decides before it builds the app. */
export function readBootstrapConfig(env: Env = process.env) {
  return Object.freeze({
    PRODUCTION: env.NODE_ENV === 'production',
    // Production migrates in its own step before the rollout.
    MIGRATE_ON_START: readEnvBool('MIGRATE_ON_START', env.NODE_ENV !== 'production', env)
  });
}

/** Who is invited to the VoiceRoom R beta; anything unknown invites nobody. */
function readRBetaInvites(env: Env): 'off' | 'listed' | 'all' {
  const value = (env.R_BETA_INVITES || '').trim();
  return value === 'listed' || value === 'all' ? value : 'off';
}

/** A measured number to promise, or null: unset and invalid values promise nothing. */
function readRBetaGain(env: Env, name: string): number | null {
  const value = Number((env[name] || '').trim());
  return Number.isFinite(value) && value >= 1 ? value : null;
}

/** Where uploaded chat media lives unless MEDIA_STORAGE_DIR says otherwise. */
export const DEFAULT_MEDIA_STORAGE_DIR = '/data/media';

// The same directory for the API and the media workers.
function readMediaStorageDir(env: Env): string {
  return String(env.MEDIA_STORAGE_DIR || DEFAULT_MEDIA_STORAGE_DIR).trim();
}

export function readApiConfig(env: Env = process.env) {
  const int = (name: string, fallback: number, min: number): number => readEnvInt(name, fallback, min, env);
  const messageDeliveryMode = readMessageDeliveryMode(env);
  const gatePublicUrl = cleanLiveKitUrl(env.LIVEKIT_GATE_PUBLIC_URL || env.LIVEKIT_URL || '');

  return Object.freeze({
    API_PREFIX: '/api',
    HOST: (env.HOST || '127.0.0.1').trim(),
    // 0 asks the OS for a free port.
    PORT: int('PORT', 3000, 0),
    SOCKET_PATH: (env.SOCKET_PATH || '').trim(),
    MAX_ROOM_PEERS: int('MAX_ROOM_PEERS', 12, 1),
    // People in voice on the whole server; 0 leaves it uncapped.
    MAX_VOICE_PEERS: int('MAX_VOICE_PEERS', 0, 0),
    MEDIA_BUDGET_MBPS: int('MEDIA_BUDGET_MBPS', 0, 0),
    MEDIA_BUDGET_VOICE_PEERS: int('MEDIA_BUDGET_VOICE_PEERS', 0, 0),
    MAX_ROOM_SCREENS: int('MAX_ROOM_SCREENS', 0, 0),
    MAX_ROOMS: int('MAX_ROOMS', 100, 1),
    KEEPALIVE_MS: int('SSE_KEEPALIVE_MS', 15000, 1000),
    BODY_LIMIT_BYTES: int('BODY_LIMIT_BYTES', 65536, 1024),
    TRUST_PROXY: readEnvBool('TRUST_PROXY', false, env),
    PRODUCTION: env.NODE_ENV === 'production',
    // The LiveKit JWT only has to survive the join: LiveKit refreshes it for a
    // connected participant, so a short TTL bounds how long a leaked token is
    // useful. The gate credential is revocable server-side and keeps the long
    // TTL that signal resumes and in-place reconnects rely on.
    LIVEKIT_TOKEN_TTL_SECONDS: int('LIVEKIT_TOKEN_TTL_SECONDS', 600, 60),
    LIVEKIT_GATE_CREDENTIAL_TTL_SECONDS: int('LIVEKIT_GATE_CREDENTIAL_TTL_SECONDS', 21600, 60),
    LIVEKIT_ROSTER_WAIT_MS: int('LIVEKIT_ROSTER_WAIT_MS', 5000, 0),
    // The realtime join is already on its way when the token request arrives, so
    // this wait is short; a Map lookup every 5 ms costs nothing and every join waits on it.
    ROSTER_POLL_INTERVAL_MS: 5,
    LIVEKIT_GATE_PUBLIC_URL: gatePublicUrl,
    // The LiveKit URL the CSP admits: the public gate, else the SFU itself.
    LIVEKIT_CSP_URL: cleanLiveKitUrl(gatePublicUrl || env.LIVEKIT_URL || ''),
    LIVEKIT_GATE_SECRET: (env.LIVEKIT_GATE_SECRET || '').trim(),
    // Must match the gate's: it compares the JWT room with the credential room.
    LIVEKIT_ROOM_PREFIX: normalizeLiveKitRoomPrefix(env.LIVEKIT_ROOM_PREFIX),
    ROOM_IDLE_TTL_MS: int('ROOM_IDLE_TTL_MS', 900000, 1000),
    ROOM_PRUNE_INTERVAL_MS: int('ROOM_PRUNE_INTERVAL_MS', 60000, 0),
    ROOM_CHAT_RATE_LIMIT: int('ROOM_CHAT_RATE_LIMIT', 60, 0),
    ROOM_CHAT_RATE_WINDOW_MS: int('ROOM_CHAT_RATE_WINDOW_MS', 60000, 1000),
    ROOM_CREATE_RATE_LIMIT: int('ROOM_CREATE_RATE_LIMIT', 20, 0),
    ROOM_CREATE_RATE_WINDOW_MS: int('ROOM_CREATE_RATE_WINDOW_MS', 60000, 1000),
    MAX_TEMP_ROOMS_PER_IP: int('MAX_TEMP_ROOMS_PER_IP', int('MAX_EMPTY_ROOMS_PER_IP', 1, 0), 0),
    MAX_KEYED_ROOMS_PER_IP: int('MAX_KEYED_ROOMS_PER_IP', 10, 0),
    MAX_STATIC_ROOMS_PER_USER: int('MAX_STATIC_ROOMS_PER_USER', 3, 0),
    MAX_ROOM_BANS: int('MAX_ROOM_BANS', 100, 1),
    ROOM_CREATE_POW_DIFFICULTY: Math.min(int('ROOM_CREATE_POW_DIFFICULTY', 14, 0), 32),
    ROOM_CREATE_POW_TTL_MS: int('ROOM_CREATE_POW_TTL_MS', 120000, 10000),
    // Signs room-creation challenges; empty means a random key per process.
    POW_SECRET: env.POW_SECRET || '',
    SESSION_TTL_MS: int('SESSION_TTL_MS', 30 * 24 * 60 * 60 * 1000, 60000),
    SESSION_COOKIE_NAME: 'vr_session',
    SESSION_COOKIE_SECURE: readEnvBool('SESSION_COOKIE_SECURE', env.NODE_ENV === 'production', env),
    AUTH_RATE_LIMIT: int('AUTH_RATE_LIMIT', 30, 0),
    AUTH_RATE_WINDOW_MS: int('AUTH_RATE_WINDOW_MS', 60000, 1000),
    LOGIN_FAILURE_LIMIT: int('LOGIN_FAILURE_LIMIT', 10, 0),
    LOGIN_FAILURE_WINDOW_MS: int('LOGIN_FAILURE_WINDOW_MS', 900000, 1000),
    GEOIP_DB_PATH: String(env.GEOIP_DB_PATH || '').trim(),
    // Close code for sockets whose account session was ended; clients stop
    // reconnecting and return to the sign-in screen instead.
    SESSION_REVOKED_CLOSE_CODE: SESSION_ENDED_CLOSE_CODE,
    DM_RATE_LIMIT: int('DM_RATE_LIMIT', 30, 0),
    DM_NEW_CHAT_DAILY_LIMIT: int('DM_NEW_CHAT_DAILY_LIMIT', 10, 0),
    DM_UNANSWERED_LIMIT: int('DM_UNANSWERED_LIMIT', 3, 0),
    DM_RATE_WINDOW_MS: int('DM_RATE_WINDOW_MS', 10000, 1000),
    FRIEND_REQUEST_RATE_LIMIT: int('FRIEND_REQUEST_RATE_LIMIT', 20, 0),
    FRIEND_REQUEST_RATE_WINDOW_MS: int('FRIEND_REQUEST_RATE_WINDOW_MS', 60000, 1000),
    FRIEND_SEARCH_RATE_LIMIT: int('FRIEND_SEARCH_RATE_LIMIT', 60, 0),
    FRIEND_SEARCH_RATE_WINDOW_MS: int('FRIEND_SEARCH_RATE_WINDOW_MS', 60000, 1000),
    RING_RATE_LIMIT: int('RING_RATE_LIMIT', 1, 0),
    RING_RATE_WINDOW_MS: int('RING_RATE_WINDOW_MS', 30000, 1000),
    RING_TTL_MS: int('RING_TTL_MS', 30000, 1000),
    AVATAR_UPLOAD_RATE_LIMIT: int('AVATAR_UPLOAD_RATE_LIMIT', 10, 0),
    AVATAR_UPLOAD_RATE_WINDOW_MS: int('AVATAR_UPLOAD_RATE_WINDOW_MS', 60000, 1000),
    PUSH_SUBSCRIPTION_RATE_LIMIT: int('PUSH_SUBSCRIPTION_RATE_LIMIT', 20, 0),
    PUSH_SUBSCRIPTION_RATE_WINDOW_MS: int('PUSH_SUBSCRIPTION_RATE_WINDOW_MS', 60000, 1000),
    MAX_PUSH_SUBSCRIPTIONS_PER_USER: int('MAX_PUSH_SUBSCRIPTIONS_PER_USER', 10, 1),
    // Accounts that review reports and may remove any message. Empty means
    // reports are still collected, but nobody can review them in the app.
    PLATFORM_ADMIN_USER_IDS: Object.freeze(
      String(env.PLATFORM_ADMIN_USER_IDS || '')
        .split(',')
        .map((id) => id.trim())
        .filter(Boolean)
    ),
    // Accounts VoiceRoom writes to about each new support message and call
    // feedback answer. Empty sends no alerts.
    STAFF_ALERT_USER_IDS: Object.freeze(
      String(env.STAFF_ALERT_USER_IDS || '')
        .split(',')
        .map((id) => id.trim())
        .filter(Boolean)
    ),
    // The main site and the admin app as origins; compose derives both from
    // DOMAIN. The admin app signs in by a handoff from one to the other. The
    // defaults are the local dev servers.
    SITE_ORIGIN: cleanOrigin(env.SITE_ORIGIN) || 'http://127.0.0.1:5180',
    SITE_ANALYTICS: {
      origin: cleanOrigin(env.SITE_ANALYTICS_ORIGIN),
      endpoint: readEnvBool('SITE_ANALYTICS_ENABLED', false, env) ? cleanOrigin(env.UMAMI_INTERNAL_ORIGIN) : '',
      website: (env.UMAMI_WEBSITE_ID || '').trim(),
      databaseUrl: (env.UMAMI_READER_DATABASE_URL || '').trim()
    },
    ADMIN_ORIGIN: cleanOrigin(env.ADMIN_ORIGIN) || 'http://127.0.0.1:5181',
    REPORT_RATE_LIMIT: int('REPORT_RATE_LIMIT', 10, 0),
    REPORT_RATE_WINDOW_MS: int('REPORT_RATE_WINDOW_MS', 60000, 1000),
    CALL_FEEDBACK_RATE_LIMIT: int('CALL_FEEDBACK_RATE_LIMIT', 5, 0),
    CALL_FEEDBACK_RATE_WINDOW_MS: int('CALL_FEEDBACK_RATE_WINDOW_MS', 600000, 1000),
    // Browser log intake is a public write path into the log stream, so it
    // stays off unless an operator turns it on per environment.
    WIDGET_ENABLED: readEnvBool('WIDGET_ENABLED', false, env),
    CLIENT_LOG_INTAKE_ENABLED: readEnvBool('CLIENT_LOG_INTAKE_ENABLED', false, env),
    CLIENT_LOG_RATE_LIMIT: int('CLIENT_LOG_RATE_LIMIT', 6, 0),
    CLIENT_LOG_RATE_WINDOW_MS: int('CLIENT_LOG_RATE_WINDOW_MS', 60000, 1000),
    CLIENT_VITALS_RATE_LIMIT: int('CLIENT_VITALS_RATE_LIMIT', 120, 0),
    CLIENT_VITALS_RATE_WINDOW_MS: int('CLIENT_VITALS_RATE_WINDOW_MS', 60000, 1000),
    // One account cannot pin an unbounded number of keep-alive sockets.
    MAX_REALTIME_STREAMS_PER_USER: int('MAX_REALTIME_STREAMS_PER_USER', 8, 1),
    MAX_GUEST_STREAMS_PER_IP: int('MAX_GUEST_STREAMS_PER_IP', 8, 1),
    WS_MAX_PAYLOAD_BYTES: int('WS_MAX_PAYLOAD_BYTES', 64 * 1024, 1024),
    RETENTION_PURGE_INTERVAL_MS: int('RETENTION_PURGE_INTERVAL_MS', 60 * 60 * 1000, 0),
    RETENTION_KEEP_DELETED_MS: int('RETENTION_KEEP_DELETED_MS', 30 * 24 * 60 * 60 * 1000, 60000),
    // A link preview makes the API open a URL a user posted, so it is opt-in.
    LINK_PREVIEWS_ENABLED: readEnvBool('LINK_PREVIEWS_ENABLED', false, env),
    VOICE_CALLS_ENABLED: readEnvBool('VOICE_CALLS_ENABLED', false, env),
    NEW_YEAR_FORCE: readNewYearForce(env),
    NEW_YEAR_FORCE_MIDNIGHT: readNewYearForceMidnight(env),
    UPLOADS_DIR: readUploadsDir(env),
    MEDIA_STORAGE_DIR: readMediaStorageDir(env),
    MEDIA_MIN_FREE_BYTES: int('MEDIA_MIN_FREE_BYTES', 2 * 1024 * 1024 * 1024, 1),
    MESSAGE_DIRECT_EMIT_ENABLED: messageDeliveryMode.directEmitEnabled,
    MESSAGE_DELIVERY_LISTEN_ENABLED: readEnvBool('MESSAGE_DELIVERY_LISTEN_ENABLED', true, env),
    REALTIME_RECONNECT_LEASE_MS: resolveRealtimeReconnectLeaseMs(env),
    PUSH: readPushConfig(env),
    RUSTORE_PUSH: readRuStorePushConfig(env),
    ANDROID_MIN_VERSION: readAndroidMinVersion(env),
    ANDROID_CALL_PUSH_MIN_VERSION: readAndroidMinVersion(env, 'ANDROID_CALL_PUSH_MIN_VERSION'),
    LIVEKIT_METRICS_URL: readLiveKitMetricsUrl(env),
    LIVEKIT_SECONDARY_METRICS_URL: readLiveKitMetricsUrl(env, 'LIVEKIT_SECONDARY_METRICS_URL'),
    // The list of desktop builds on the download server.
    DESKTOP_RELEASE_URL: (env.DESKTOP_RELEASE_URL || 'https://dl.voiceroom.ru/downloads.json').trim(),
    DESKTOP_RELEASE_CACHE_MS: int('DESKTOP_RELEASE_CACHE_MS', 600000, 1000),
    DESKTOP_RELEASE_TIMEOUT_MS: int('DESKTOP_RELEASE_TIMEOUT_MS', 6000, 1000),
    // The signed manifest of VoiceRoom R; cached and timed like the list above.
    R_RELEASE_URL: (env.R_RELEASE_URL || 'https://dl.voiceroom.ru/windows/latest.json').trim(),
    R_BETA: Object.freeze({
      invites: readRBetaInvites(env),
      logins: Object.freeze(
        String(env.R_BETA_LOGINS || '')
          .split(',')
          .map((login) => login.trim())
          .filter(Boolean)
      ),
      gain: Object.freeze({
        voiceCpu: readRBetaGain(env, 'R_BETA_VOICE_CPU_GAIN'),
        streamCpu: readRBetaGain(env, 'R_BETA_STREAM_CPU_GAIN'),
        voiceMemoryMb: readRBetaGain(env, 'R_BETA_VOICE_MEMORY_MB'),
        streamMemoryMb: readRBetaGain(env, 'R_BETA_STREAM_MEMORY_MB')
      })
    })
  });
}

/** What a worker process reads: which worker, its metrics endpoint and the media claims. */
export function readWorkerConfig(env: Env = process.env) {
  return Object.freeze({
    WORKER_NAME: String(env.VOICE_ROOM_WORKER || '').trim(),
    WORKER_METRICS_HOST: env.WORKER_METRICS_HOST || '0.0.0.0',
    WORKER_METRICS_PORT: Number(env.WORKER_METRICS_PORT || 9464),
    MEDIA_STORAGE_DIR: readMediaStorageDir(env),
    MEDIA_MAINTENANCE_CLAIM_ENABLED: readEnvBool('MEDIA_MAINTENANCE_CLAIM_ENABLED', false, env),
    MEDIA_PROCESSING_CLAIM_ENABLED: readEnvBool('MEDIA_PROCESSING_CLAIM_ENABLED', false, env),
    MEDIA_RECONCILIATION_CLAIM_ENABLED: readEnvBool('MEDIA_RECONCILIATION_CLAIM_ENABLED', false, env)
  });
}

/** The message delivery worker: off unless claims are on (and direct emit off). */
export function readMessageDeliveryWorkerConfig(env: Env = process.env) {
  const int = (name: string, fallback: number, min: number): number => readEnvInt(name, fallback, min, env);
  return Object.freeze({
    CLAIM_ENABLED: readMessageDeliveryMode(env).claimEnabled,
    BATCH_SIZE: int('MESSAGE_DELIVERY_BATCH_SIZE', 100, 1),
    IDLE_MS: int('MESSAGE_DELIVERY_IDLE_MS', 250, 10),
    LEASE_MS: int('MESSAGE_DELIVERY_LEASE_MS', 30_000, 1_000),
    MAX_ATTEMPTS: int('MESSAGE_DELIVERY_MAX_ATTEMPTS', 12, 1),
    RENEW_MS: int('MESSAGE_DELIVERY_RENEW_MS', 10_000, 100),
    STALE_CLAIM_MS: int('MESSAGE_DELIVERY_STALE_CLAIM_MS', 60_000, 1_000)
  });
}

/** The notification delivery worker: off unless its claims are on. */
export function readNotificationDeliveryWorkerConfig(env: Env = process.env) {
  const int = (name: string, fallback: number, min: number): number => readEnvInt(name, fallback, min, env);
  return Object.freeze({
    CLAIM_ENABLED: readEnvBool('NOTIFICATION_DELIVERY_CLAIM_ENABLED', false, env),
    BATCH_SIZE: int('NOTIFICATION_DELIVERY_BATCH_SIZE', 50, 1),
    LEASE_MS: int('NOTIFICATION_DELIVERY_LEASE_MS', 120000, 1000),
    RENEW_MS: int('NOTIFICATION_DELIVERY_RENEW_MS', 30000, 100),
    MAX_ATTEMPTS: int('NOTIFICATION_DELIVERY_MAX_ATTEMPTS', 8, 1),
    RUSTORE_PUSH: readRuStorePushConfig(env),
    ANDROID_MIN_VERSION: readAndroidMinVersion(env)
  });
}

export type ApiConfig = ReturnType<typeof readApiConfig>;

// The secret behind the keys stored instead of IP addresses (lib/ip-key.ts).
// It is drawn from the cursor keys, which production always has, under a label
// of its own: no extra setting, and the same keys across restarts and deploys.
export function resolveIpKeySecret({
  env = process.env,
  fallbackGateSecret = ''
}: { env?: NodeJS.ProcessEnv; fallbackGateSecret?: string } = {}): string {
  const cursorKeys = resolveCursorHmacKeys({ context: 'ip-key', env, fallbackGateSecret });
  return crypto.createHash('sha256').update(`voice-room-ip-key:${cursorKeys}`).digest('hex');
}

// The keys that sign history and membership cursors: configured in
// production, derived from the gate secret or a development seed elsewhere.
export function resolveCursorHmacKeys({
  context,
  env = process.env,
  fallbackGateSecret = ''
}: { context?: string; env?: NodeJS.ProcessEnv; fallbackGateSecret?: string } = {}): string {
  const configured = env.VOICE_ROOM_CURSOR_HMAC_KEYS || env.CURSOR_HMAC_KEYS || env.CURSOR_HMAC_KEY;
  if (configured) return configured;

  if (env.NODE_ENV === 'production') {
    throw new Error('VOICE_ROOM_CURSOR_HMAC_KEYS is required in production');
  }

  const liveKitGateSecret =
    typeof env.LIVEKIT_GATE_SECRET === 'string' ? env.LIVEKIT_GATE_SECRET.trim() : fallbackGateSecret;
  if (liveKitGateSecret.length >= 32) return `${liveKitGateSecret}:${context}-cursors`;

  const developmentSeed =
    context === 'membership' ? 'voice-room-development-membership' : 'voice-room-development-cursors';
  return crypto
    .createHash('sha256')
    .update(String(env.POW_SECRET || developmentSeed))
    .digest('hex');
}
