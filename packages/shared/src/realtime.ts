// The realtime (WebSocket) envelope: what a client may send, what the server
// answers, typing notices, and the room summary the lobby shows. Both ends
// check frames against the schemas of contracts/realtime.ts here.

import { Value } from 'typebox/value';
import type { TSchema } from 'typebox';
import type { ErrorCode } from './contracts/errors.ts';
import {
  ClientCommandFrames,
  ServerErrorFrame,
  ServerEventFrames,
  type ClientCommand,
  type ClientCommandType,
  type RoomPeerSummary,
  type RoomRealtimeSummary,
  type RoomTypist,
  type ServerEventOf,
  type ServerEvents,
  type ServerEventType,
  type ServerFrame,
  type TypingActivity
} from './contracts/realtime.ts';
import type { LobbyRoom, PublicPeer } from './contracts/rooms.ts';
import { cleanName } from './validation.ts';
import { isRecord } from './guards.ts';
import { firstMismatch } from './contracts/http.ts';
import { NativeVoiceStage } from './contracts/admission.ts';
import { validVoiceDiagnosticsPoll } from './contracts/voice-measurements.ts';

export const MAX_VISIBLE_ROOM_PEERS = 5 as const;
export const SUMMARY_COALESCE_MS = 75 as const;
/** Close code the API sends when the account session ended; the client must not reconnect on it. */
export const SESSION_ENDED_CLOSE_CODE = 4401 as const;

export type { RoomPeerSummary, RoomRealtimeSummary, RoomTypist, TypingActivity };
/** Any frame the server sends. */
export type ServerEnvelope = ServerFrame;

// A typing notice is only a hint and is never stored: a client repeats it at
// most every TYPING_NOTICE_INTERVAL_MS while its composer has text, and a
// receiver drops it TYPING_NOTICE_TTL_MS after the last one arrived.
export const TYPING_NOTICE_INTERVAL_MS = 2500 as const;
export const TYPING_NOTICE_TTL_MS = 6000 as const;
// What the person is doing in the composer.
export const TYPING_ACTIVITIES: readonly TypingActivity[] = Object.freeze(['typing', 'emoji']);

function isClientCommandType(type: string): type is ClientCommandType {
  return Object.hasOwn(ClientCommandFrames, type);
}

function isServerEventType(type: string): type is ServerEventType {
  return Object.hasOwn(ServerEventFrames, type);
}

/** A frame as it arrived: a type and an object payload, not yet checked against its command. */
type RawEnvelope = { id?: string | undefined; type: string; payload: Record<string, unknown> };

export function parseClientEnvelope(
  raw: unknown
): { ok: true; envelope: RawEnvelope } | { ok: false; code: ErrorCode } {
  if (typeof raw !== 'string' || !raw.trim()) {
    return { ok: false, code: 'empty_message' };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false, code: 'invalid_json' };
  }

  if (!isRecord(parsed) || typeof parsed.type !== 'string' || !parsed.type.trim()) {
    return { ok: false, code: 'invalid_envelope' };
  }

  if (parsed.payload !== undefined && !isRecord(parsed.payload) && parsed.payload !== null) {
    return { ok: false, code: 'invalid_payload' };
  }

  return {
    ok: true,
    envelope: {
      id: typeof parsed.id === 'string' ? parsed.id : undefined,
      type: parsed.type.trim(),
      // No payload, or null, sends nothing.
      payload: isRecord(parsed.payload) ? parsed.payload : {}
    }
  };
}

/** The one way the API builds an event: the payload must be the one its type carries. */
export function buildServerEnvelope<Type extends ServerEventType>(
  type: Type,
  payload: ServerEvents[Type],
  id?: unknown
): ServerEventOf<Type> {
  const envelope: ServerEventOf<Type> = { type, payload };
  if (typeof id === 'string' && id) envelope.id = id;
  return envelope;
}

export function buildServerErrorEnvelope(code: ErrorCode, message: string, id?: unknown): ServerErrorFrame {
  const envelope: ServerErrorFrame = {
    type: 'error',
    error: { code, message }
  };
  if (typeof id === 'string' && id) envelope.id = id;
  return envelope;
}

/** A peer the lobby card shows: a public peer, of which only these fields are read. */
export type PeerSummarySource = Pick<PublicPeer, 'id'> &
  Partial<
    Pick<PublicPeer, 'accountUserId' | 'avatarAccent' | 'avatarColorKey' | 'avatarUrl' | 'hat' | 'muted' | 'name'>
  >;

/** A room the lobby card describes: a lobby room, of which only these fields are read. */
export type RoomSummarySource = Pick<LobbyRoom, 'roomId' | 'relationship'> &
  Partial<Pick<LobbyRoom, 'avatarUrl' | 'name' | 'isStatic' | 'lastMessageAt' | 'unreadCount'>>;

/** Picks a peer's avatar colour when it carries none. */
export type AvatarColorResolver = (peerId: string) => string;

export function toRoomPeerSummary(
  peer: PeerSummarySource,
  resolveAvatarColorKey?: AvatarColorResolver
): RoomPeerSummary {
  return {
    id: peer.id,
    ...(peer.accountUserId ? { accountUserId: peer.accountUserId } : {}),
    avatarAccent: peer.avatarAccent ?? null,
    avatarColorKey: peer.avatarColorKey || resolveAvatarColorKey?.(peer.id) || 'blurple',
    avatarUrl: peer.avatarUrl ?? null,
    ...(peer.hat ? { hat: peer.hat } : {}),
    muted: Boolean(peer.muted),
    name: cleanName(peer.name)
  };
}

export function buildRoomRealtimeSummary(
  room: RoomSummarySource,
  peers: readonly PeerSummarySource[],
  resolveAvatarColorKey?: AvatarColorResolver
): RoomRealtimeSummary {
  const visiblePeers = peers
    .slice(0, MAX_VISIBLE_ROOM_PEERS)
    .map((peer) => toRoomPeerSummary(peer, resolveAvatarColorKey));
  const peerCount = peers.length;

  return {
    roomId: room.roomId,
    avatarUrl: room.avatarUrl ?? null,
    name: room.name || '',
    isStatic: Boolean(room.isStatic),
    relationship: room.relationship,
    peers: peerCount,
    visiblePeers,
    hiddenPeerCount: Math.max(0, peerCount - visiblePeers.length),
    lastMessageAt: room.lastMessageAt ?? null,
    ...(room.unreadCount === undefined ? {} : { unreadCount: room.unreadCount })
  };
}

// A refused command names the first wrong field in this order, so a client
// learns which value to fix; anything else is invalid_payload.
const FIELD_CODES: ReadonlyArray<readonly [field: string, code: ErrorCode]> = [
  ['roomId', 'invalid_room_id'],
  ['peerId', 'invalid_peer_id'],
  ['sessionToken', 'invalid_session_token'],
  ['name', 'invalid_name'],
  ['kind', 'invalid_media_kind'],
  ['userId', 'invalid_user_id'],
  ['activity', 'invalid_typing_activity'],
  ['at', 'invalid_ping']
];

function refusalCode(schema: TSchema, payload: unknown): ErrorCode {
  const fields = new Set<string>();
  for (const error of Value.Errors(schema, payload)) {
    if (error.keyword === 'required') {
      for (const field of error.params.requiredProperties) fields.add(field);
    } else {
      fields.add(error.instancePath.split('/')[1] ?? '');
    }
  }
  return FIELD_CODES.find(([field]) => fields.has(field))?.[1] ?? 'invalid_payload';
}

/**
 * Checks a parsed frame against its command's schema. This is the one place a
 * client frame becomes a typed ClientCommand: fields the schema does not name
 * are dropped, and every field a handler reads is checked here.
 */
export function validateClientCommand(
  envelope: unknown
): { ok: true; envelope: ClientCommand } | { ok: false; code: ErrorCode } {
  if (!isRecord(envelope) || typeof envelope.type !== 'string') {
    return { ok: false, code: 'invalid_envelope' };
  }
  const type = envelope.type;
  if (!isClientCommandType(type)) {
    return { ok: false, code: 'unknown_type' };
  }

  const schema = ClientCommandFrames[type];
  const payloadSchema = schema.properties.payload;
  const payload = Value.Clean(payloadSchema, isRecord(envelope.payload) ? Value.Clone(envelope.payload) : {});
  const id = typeof envelope.id === 'string' && envelope.id ? envelope.id : undefined;
  const command = { ...(id ? { id } : {}), type, payload };
  if (!Value.Check(schema, command)) {
    return { ok: false, code: refusalCode(payloadSchema, payload) };
  }
  if (
    command.type === 'room.voice.report' &&
    ((command.payload.diagnostics &&
      (!command.payload.receiveEngine ||
        !validVoiceDiagnosticsPoll(command.payload.diagnostics, command.payload.receiveEngine))) ||
      (command.payload.nativeHeard?.playedSamples !== undefined &&
        (command.payload.receiveEngine !== 'native' ||
          command.payload.nativeHeard.concealedSamples > command.payload.nativeHeard.playedSamples)))
  ) {
    return { ok: false, code: 'invalid_payload' };
  }
  return { ok: true, envelope: command };
}

/**
 * Checks a frame the server sent against its event's schema (or the error
 * frame's). A frame that does not match, or names an event this build does not
 * know, is refused with the type it claimed and the first mismatch, so the
 * receiver can log it.
 */
export function parseServerFrame(
  frame: unknown
): { ok: true; frame: ServerFrame } | { ok: false; type: string; reason: string } {
  if (!isRecord(frame) || typeof frame.type !== 'string') return { ok: false, type: '', reason: 'not a frame' };
  const type = frame.type;
  if (type === 'error') {
    return Value.Check(ServerErrorFrame, frame)
      ? { ok: true, frame }
      : { ok: false, type, reason: firstMismatch(ServerErrorFrame, frame) };
  }
  if (!isServerEventType(type)) return { ok: false, type, reason: 'unknown event type' };
  // A new rollout stage must leave the canonical roster usable by this client.
  const decoded =
    type === 'room.snapshot' &&
    isRecord(frame.payload) &&
    isRecord(frame.payload.nativeVoice) &&
    !Value.Check(NativeVoiceStage, frame.payload.nativeVoice.stage)
      ? { ...frame, payload: { ...frame.payload, nativeVoice: { ...frame.payload.nativeVoice, stage: 'off' } } }
      : frame;
  const schema = ServerEventFrames[type];
  return Value.Check(schema, decoded)
    ? { ok: true, frame: decoded }
    : { ok: false, type, reason: firstMismatch(schema, decoded) };
}
