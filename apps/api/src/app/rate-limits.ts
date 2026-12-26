// The API's rate limits and the room-creation proof of work, one set per app.

import crypto from 'node:crypto';
import { createProofOfWork } from '../lib/pow.ts';
import { createFailureLimiter, createRateLimiter } from '../lib/rate-limit.ts';
import type { readApiConfig } from './config.ts';

type ApiConfig = ReturnType<typeof readApiConfig>;

export function createRateLimits(config: ApiConfig) {
  const limiter = (limit: number, windowMs: number) => createRateLimiter({ limit, windowMs });
  return {
    pow: createProofOfWork({
      secret: config.POW_SECRET || crypto.randomBytes(32),
      difficulty: config.ROOM_CREATE_POW_DIFFICULTY,
      ttlMs: config.ROOM_CREATE_POW_TTL_MS
    }),
    roomCreate: limiter(config.ROOM_CREATE_RATE_LIMIT, config.ROOM_CREATE_RATE_WINDOW_MS),
    roomMediaSwitch: limiter(6, 10 * 60_000),
    roomChat: limiter(config.ROOM_CHAT_RATE_LIMIT, config.ROOM_CHAT_RATE_WINDOW_MS),
    ring: limiter(config.RING_RATE_LIMIT, config.RING_RATE_WINDOW_MS),
    auth: limiter(config.AUTH_RATE_LIMIT, config.AUTH_RATE_WINDOW_MS),
    loginFailures: createFailureLimiter({
      limit: config.LOGIN_FAILURE_LIMIT,
      windowMs: config.LOGIN_FAILURE_WINDOW_MS
    }),
    dm: limiter(config.DM_RATE_LIMIT, config.DM_RATE_WINDOW_MS),
    friendRequests: limiter(config.FRIEND_REQUEST_RATE_LIMIT, config.FRIEND_REQUEST_RATE_WINDOW_MS),
    friendSearch: limiter(config.FRIEND_SEARCH_RATE_LIMIT, config.FRIEND_SEARCH_RATE_WINDOW_MS),
    // As often as the friend search, counted apart from it.
    dmSearch: limiter(config.FRIEND_SEARCH_RATE_LIMIT, config.FRIEND_SEARCH_RATE_WINDOW_MS),
    avatarUploads: limiter(config.AVATAR_UPLOAD_RATE_LIMIT, config.AVATAR_UPLOAD_RATE_WINDOW_MS),
    pushSubscriptions: limiter(config.PUSH_SUBSCRIPTION_RATE_LIMIT, config.PUSH_SUBSCRIPTION_RATE_WINDOW_MS),
    clientLogs: limiter(config.CLIENT_LOG_RATE_LIMIT, config.CLIENT_LOG_RATE_WINDOW_MS),
    clientVitals: limiter(config.CLIENT_VITALS_RATE_LIMIT, config.CLIENT_VITALS_RATE_WINDOW_MS),
    siteAnalytics: limiter(120, 60_000),
    reports: limiter(config.REPORT_RATE_LIMIT, config.REPORT_RATE_WINDOW_MS),
    callFeedback: limiter(config.CALL_FEEDBACK_RATE_LIMIT, config.CALL_FEEDBACK_RATE_WINDOW_MS),
    voiceDiagnostics: limiter(12, 60_000)
  };
}

export type RateLimits = ReturnType<typeof createRateLimits>;
