// The gate credential authorizes one (room, peer, principal) admission, but the
// LiveKit JWT travelling next to it is what the SFU actually honours. Without
// tying the two together a caller could present a fresh gate credential with a
// stale JWT (issued before a server mute) or with a JWT for another room it was
// banned from. The gate does not need to verify the JWT signature — LiveKit does
// that — it only needs to refuse any token whose identity, room or issue time
// does not match the credential it just admitted.

import type { IncomingHttpHeaders } from 'node:http';
import { isArray } from '@voiceroom/shared/guards';
import {
  isLiveKitOnlyIdentity,
  isReservedPeerId,
  nativeVoiceIdentity,
  normalizePeerId
} from '@voiceroom/shared/validation';
import { isRecord } from '../../platform/record.ts';

export const DEFAULT_ROOM_PREFIX = 'voice-room-';
// A JWT minted for this admission is signed moments after the gate credential;
// allow a little clock skew between the two (both come from the same API
// process, the skew is really only integer-second rounding of `nbf`).
export const TOKEN_ISSUE_SKEW_MS = 5_000;
export const NATIVE_VOICE_LEASE_ATTRIBUTE = 'vr_native_voice_lease';

/** The part of a verified gate credential the binding compares against. */
export interface GateClaims {
  cid?: string;
  companion?: true;
  iat: number;
  peer: string;
  room: string;
}

export type BindingResult =
  | { ok: true }
  | {
      ok: false;
      code:
        | 'missing_claims'
        | 'missing_token'
        | 'ambiguous_token'
        | 'malformed_authorization'
        | 'malformed_token'
        | 'identity_mismatch'
        | 'companion_mismatch'
        | 'room_mismatch'
        | 'stale_token';
    };

export type TokenExtraction =
  { ok: true; token: string } | { ok: false; code: 'missing_token' | 'ambiguous_token' | 'malformed_authorization' };

/** The JWT claims the binding reads; LiveKit puts the room in `video.room`. */
interface LiveKitJwtPayload {
  attributes: unknown;
  sub: unknown;
  nbf: unknown;
  room: unknown;
  video: unknown;
}

export function normalizeLiveKitRoomPrefix(value: string | null | undefined): string {
  const raw = value === undefined || value === null ? DEFAULT_ROOM_PREFIX : String(value);
  return raw.replace(/[^A-Za-z0-9_.:-]/g, '-');
}

export function getLiveKitRoomName(roomId: string, prefix: string, revision = 0): string {
  return revision === 0 ? `${prefix}${roomId}` : `${prefix}${roomId}~${revision}`;
}

export function decodeJwtPayload(token: string): LiveKitJwtPayload | null {
  const parts = (token || '').split('.');
  if (parts.length !== 3 || !parts[1]) return null;
  let payload: unknown;
  try {
    payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  if (!payload || typeof payload !== 'object' || isArray(payload)) return null;
  const video = 'video' in payload ? payload.video : undefined;
  return {
    attributes: 'attributes' in payload ? payload.attributes : undefined,
    sub: 'sub' in payload ? payload.sub : undefined,
    nbf: 'nbf' in payload ? payload.nbf : undefined,
    room: isRecord(video) ? video.room : undefined,
    video
  };
}

// '' when there is no header, null when it is present but unusable.
function readBearer(value: unknown): string | null {
  if (isArray(value)) return value.length === 1 ? readBearer(value[0]) : null;
  if (typeof value !== 'string' || !value) return '';
  const match = /^Bearer\s+(\S+)$/i.exec(value.trim());
  return match?.[1] ?? null;
}

// Returns the token LiveKit itself would authenticate with: the Authorization
// header wins over the query parameter. Anything ambiguous (several query
// values, an unparsable header, header and query disagreeing) is rejected so
// the gate never checks one token while LiveKit reads another.
export function extractAccessToken(requestUrl: string | undefined, headers: IncomingHttpHeaders = {}): TokenExtraction {
  const parsed = new URL(requestUrl || '/', 'ws://gate.local');
  const queryTokens = parsed.searchParams.getAll('access_token');
  if (queryTokens.length > 1) return { ok: false, code: 'ambiguous_token' };
  const bearer = readBearer(headers.authorization);
  if (bearer === null) return { ok: false, code: 'malformed_authorization' };
  const queryToken = queryTokens[0] || '';
  if (bearer && queryToken && bearer !== queryToken) return { ok: false, code: 'ambiguous_token' };
  const token = bearer || queryToken;
  return token ? { ok: true, token } : { ok: false, code: 'missing_token' };
}

export function verifyAccessTokenBinding({
  claims,
  requestUrl,
  headers = {},
  roomPrefix = DEFAULT_ROOM_PREFIX,
  roomRevision = 0
}: {
  claims?: GateClaims | null;
  requestUrl?: string | undefined;
  headers?: IncomingHttpHeaders;
  roomPrefix?: string;
  roomRevision?: number;
} = {}): BindingResult {
  if (!claims || typeof claims !== 'object') return { ok: false, code: 'missing_claims' };
  const extracted = extractAccessToken(requestUrl, headers);
  if (!extracted.ok) return extracted;
  const payload = decodeJwtPayload(extracted.token);
  if (!payload) return { ok: false, code: 'malformed_token' };
  const canonicalPeer = claims.peer;
  const subject = claims.companion && claims.cid ? nativeVoiceIdentity(canonicalPeer, claims.cid) : canonicalPeer;
  if (isLiveKitOnlyIdentity(canonicalPeer) || payload.sub !== subject) {
    return { ok: false, code: 'identity_mismatch' };
  }
  const { room } = payload;
  if (typeof room !== 'string' || room !== getLiveKitRoomName(claims.room, roomPrefix, roomRevision)) {
    return { ok: false, code: 'room_mismatch' };
  }
  // livekit-server-sdk stamps `nbf` with the signing time, and tokens LiveKit
  // refreshes for a connected participant carry their own later `nbf`. A token
  // older than the credential therefore predates this admission.
  const notBefore = Number(payload.nbf);
  if (!Number.isFinite(notBefore) || notBefore * 1000 < Number(claims.iat) - TOKEN_ISSUE_SKEW_MS) {
    return { ok: false, code: 'stale_token' };
  }
  if (claims.companion) {
    const { attributes, video } = payload;
    if (
      !claims.cid ||
      normalizePeerId(canonicalPeer) !== canonicalPeer ||
      isReservedPeerId(canonicalPeer) ||
      !isRecord(attributes) ||
      attributes[NATIVE_VOICE_LEASE_ATTRIBUTE] !== claims.cid ||
      !isRecord(video) ||
      video.roomJoin !== true ||
      video.canSubscribe !== true ||
      video.canPublish !== false ||
      video.canPublishData !== false ||
      video.hidden !== true ||
      (video.canPublishSources !== undefined &&
        (!isArray(video.canPublishSources) || video.canPublishSources.length > 0)) ||
      video.canUpdateOwnMetadata ||
      video.roomAdmin ||
      video.roomCreate ||
      video.roomList ||
      video.roomRecord ||
      video.ingressAdmin ||
      video.destinationRoom
    )
      return { ok: false, code: 'companion_mismatch' };
  }
  return { ok: true };
}
