import crypto from 'node:crypto';
import type { NativeVoiceMediaSource } from '@voiceroom/shared/contracts/admission';
import { isUuid } from '@voiceroom/shared/validation';
import { isRecord } from '../../platform/record.ts';
import { isArray } from '@voiceroom/shared/guards';

const CREDENTIAL_PREFIX = 'vrg1';
const MEDIA_PREFIX = 'vrg2m';
const PRIVATE_CALL_PREFIX = 'vrg2c';
const PRIVATE_MEDIA_PREFIX = 'vrg2cm';
const callPeer = /^c-[0-9a-f]{32}$/;

export type GatePrincipalType = 'account' | 'guest';

export type GateClaims = {
  cid: string;
  call?: true;
  privateCall?: string;
  remotePeer?: string;
  remoteOwner?: string;
  mediaOwner?: string;
  mediaSources?: readonly NativeVoiceMediaSource[];
  companion?: true;
  owner?: true;
  exp: number | null;
  iat: number;
  peer: string;
  pEpoch: number;
  pId: string;
  pType: GatePrincipalType;
  room: string;
};

export type GateVerification =
  | { ok: true; claims: GateClaims }
  | { ok: false; code: 'malformed' | 'bad_signature' | 'malformed_payload' }
  | { ok: false; code: 'invalid_claims' | 'issued_in_future' | 'expired'; claims: Record<string, unknown> };

export type GateSignInput = {
  credentialId?: string | undefined;
  call?: true | undefined;
  privateCall?: string;
  remotePeer?: string;
  remoteOwner?: string;
  mediaOwner?: string;
  mediaSources?: readonly NativeVoiceMediaSource[];
  companion?: true | undefined;
  owner?: true | undefined;
  expiresAt?: number | null;
  issuedAt?: number | undefined;
  peerId?: string;
  principalEpoch?: number;
  principalId?: string;
  principalType?: string;
  roomId?: string;
};

export type GateCredentialSigner = {
  hash(credential: string): string;
  sign(input?: GateSignInput): string;
  verify(credential: unknown): GateVerification;
};

function base64urlJson(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}

function parseBase64urlJson(value: string): unknown {
  const parsed: unknown = JSON.parse(Buffer.from(value, 'base64url').toString('utf8'));
  return parsed;
}

function isPrincipalType(value: unknown): value is GatePrincipalType {
  return value === 'account' || value === 'guest';
}

function validPrivateCall(callId: unknown, remote: unknown, local: unknown, cid: unknown): boolean {
  return (
    isUuid(callId) &&
    isUuid(cid) &&
    typeof remote === 'string' &&
    typeof local === 'string' &&
    callPeer.test(remote) &&
    callPeer.test(local) &&
    remote !== local
  );
}

export function validMediaSources(sources: unknown): sources is NativeVoiceMediaSource[] {
  return (
    isArray(sources) &&
    sources.length <= 3 &&
    sources.every((source) => source === 'camera' || source === 'screen_share' || source === 'screen_share_audio') &&
    (!sources.includes('screen_share_audio') || sources.includes('screen_share')) &&
    new Set(sources).size === sources.length
  );
}

function validExpiry(exp: unknown, iat: number, sliding: boolean): exp is number | null {
  return exp === null ? sliding : typeof exp === 'number' && Number.isFinite(exp) && exp > iat;
}

function hashGateCredential(credential: string): string {
  return crypto.createHash('sha256').update(credential).digest('hex');
}

function signPayload(payload: string, secret: string): string {
  return crypto.createHmac('sha256', secret).update(payload).digest('base64url');
}

function normalizeGateSecret(secret: unknown): string {
  const value = typeof secret === 'string' ? secret.trim() : '';
  if (value.length < 32) {
    throw new Error('LIVEKIT_GATE_SECRET must be at least 32 characters');
  }
  return value;
}

function createGateCredentialSigner({
  secret,
  now = Date.now,
  maxFutureSkewMs = 30_000
}: {
  secret?: unknown;
  now?: () => number;
  maxFutureSkewMs?: number;
} = {}): GateCredentialSigner {
  const signingSecret = normalizeGateSecret(secret);
  const nowMs = now;

  function sign({
    credentialId = crypto.randomUUID(),
    call,
    privateCall,
    remotePeer,
    remoteOwner,
    mediaOwner,
    mediaSources,
    companion,
    owner,
    expiresAt,
    issuedAt = nowMs(),
    peerId,
    principalEpoch,
    principalId,
    principalType,
    roomId
  }: GateSignInput = {}): string {
    const body = {
      cid: credentialId || '',
      call,
      privateCall,
      remotePeer,
      remoteOwner,
      mediaOwner,
      mediaSources,
      companion,
      owner,
      exp: expiresAt === null ? null : Number(expiresAt),
      iat: Number(issuedAt),
      peer: peerId || '',
      pEpoch: Number(principalEpoch),
      pId: principalId || '',
      pType: principalType || '',
      room: roomId || ''
    };
    if (!body.cid || !body.room || !body.peer || !body.pId || !['account', 'guest'].includes(body.pType)) {
      throw new Error('Invalid gate credential payload');
    }
    if (
      ((mediaOwner !== undefined || mediaSources !== undefined) &&
        (!isUuid(mediaOwner) ||
          !isUuid(credentialId) ||
          mediaOwner === credentialId ||
          !validMediaSources(mediaSources) ||
          companion !== undefined ||
          owner !== undefined ||
          principalType !== 'account')) ||
      ((privateCall !== undefined || remotePeer !== undefined) &&
        (call !== true ||
          companion !== undefined ||
          owner !== undefined ||
          principalType !== 'account' ||
          !validPrivateCall(privateCall, remotePeer, peerId, credentialId))) ||
      (remoteOwner !== undefined || (mediaOwner !== undefined && call === true)
        ? !isUuid(remoteOwner) ||
          remoteOwner === mediaOwner ||
          remoteOwner === credentialId ||
          !isUuid(mediaOwner) ||
          !isUuid(privateCall) ||
          expiresAt !== null
        : mediaOwner !== undefined && call !== undefined) ||
      !Number.isSafeInteger(body.pEpoch) ||
      body.pEpoch < 0 ||
      !Number.isFinite(body.iat) ||
      !validExpiry(body.exp, body.iat, companion === true || owner === true || mediaOwner !== undefined) ||
      (owner !== undefined &&
        (owner !== true ||
          body.pType !== 'account' ||
          call !== undefined ||
          companion !== undefined ||
          !isUuid(body.cid)))
    ) {
      throw new Error('Invalid gate credential epoch or time claims');
    }
    const payload = base64urlJson(body);
    const prefix = remoteOwner
      ? PRIVATE_MEDIA_PREFIX
      : mediaOwner
        ? MEDIA_PREFIX
        : privateCall
          ? PRIVATE_CALL_PREFIX
          : CREDENTIAL_PREFIX;
    const signature = signPayload(prefix === CREDENTIAL_PREFIX ? payload : prefix + '.' + payload, signingSecret);
    return `${prefix}.${payload}.${signature}`;
  }

  function verify(credential: unknown): GateVerification {
    const parts = (typeof credential === 'string' ? credential : '').split('.');
    const [prefix, payload, signature] = parts;
    if (
      parts.length !== 3 ||
      (prefix !== CREDENTIAL_PREFIX &&
        prefix !== PRIVATE_CALL_PREFIX &&
        prefix !== MEDIA_PREFIX &&
        prefix !== PRIVATE_MEDIA_PREFIX) ||
      payload === undefined ||
      signature === undefined
    )
      return { ok: false, code: 'malformed' };
    const expected = signPayload(prefix === CREDENTIAL_PREFIX ? payload : prefix + '.' + payload, signingSecret);
    if (
      Buffer.byteLength(signature) !== Buffer.byteLength(expected) ||
      !crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(expected))
    ) {
      return { ok: false, code: 'bad_signature' };
    }
    let claims: unknown;
    try {
      claims = parseBase64urlJson(payload);
    } catch {
      return { ok: false, code: 'malformed_payload' };
    }
    // Only this signer writes payloads, so a signed one is always an object.
    if (!isRecord(claims)) return { ok: false, code: 'malformed_payload' };
    const {
      cid,
      call,
      privateCall,
      remotePeer,
      remoteOwner,
      mediaOwner,
      mediaSources,
      companion,
      owner,
      room,
      peer,
      pId,
      pType,
      iat,
      exp
    } = claims;
    const pEpoch = Number(claims.pEpoch);
    if (
      (prefix === MEDIA_PREFIX || prefix === PRIVATE_MEDIA_PREFIX
        ? !isUuid(mediaOwner) ||
          !isUuid(cid) ||
          mediaOwner === cid ||
          !validMediaSources(mediaSources) ||
          companion !== undefined ||
          owner !== undefined ||
          pType !== 'account'
        : mediaOwner !== undefined || mediaSources !== undefined) ||
      (prefix === PRIVATE_CALL_PREFIX || prefix === PRIVATE_MEDIA_PREFIX
        ? call !== true || !validPrivateCall(privateCall, remotePeer, peer, cid)
        : privateCall !== undefined || remotePeer !== undefined) ||
      (prefix === PRIVATE_MEDIA_PREFIX
        ? !isUuid(remoteOwner) || remoteOwner === mediaOwner || remoteOwner === cid || exp !== null
        : remoteOwner !== undefined || (prefix === MEDIA_PREFIX && call !== undefined)) ||
      typeof cid !== 'string' ||
      !cid ||
      (call !== undefined && (call !== true || pType !== 'account' || companion !== undefined)) ||
      (companion !== undefined && companion !== true) ||
      (owner !== undefined &&
        (owner !== true || pType !== 'account' || call !== undefined || companion !== undefined || !isUuid(cid))) ||
      typeof room !== 'string' ||
      !room ||
      typeof peer !== 'string' ||
      !peer ||
      typeof pId !== 'string' ||
      !pId ||
      !isPrincipalType(pType) ||
      typeof iat !== 'number' ||
      !Number.isFinite(iat) ||
      !validExpiry(exp, iat, companion === true || owner === true || mediaOwner !== undefined) ||
      !Number.isSafeInteger(pEpoch) ||
      pEpoch < 0
    ) {
      return { ok: false, code: 'invalid_claims', claims };
    }
    if (iat > nowMs() + Math.max(0, maxFutureSkewMs || 0)) {
      return { ok: false, code: 'issued_in_future', claims };
    }
    if (exp !== null && exp <= nowMs()) return { ok: false, code: 'expired', claims };
    return {
      ok: true,
      claims: {
        cid,
        ...(call && { call }),
        ...(typeof privateCall === 'string' && typeof remotePeer === 'string' && { privateCall, remotePeer }),
        ...(typeof remoteOwner === 'string' && { remoteOwner }),
        ...(typeof mediaOwner === 'string' && validMediaSources(mediaSources) && { mediaOwner, mediaSources }),
        ...(companion && { companion }),
        ...(owner && { owner }),
        exp,
        iat,
        peer,
        pEpoch,
        pId,
        pType,
        room
      }
    };
  }

  return {
    hash: hashGateCredential,
    sign,
    verify
  };
}

export { createGateCredentialSigner };
