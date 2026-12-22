// Media admission: the LiveKit credentials a peer already in a room's roster
// gets to join its voice. Refusal codes drive the client's retry decisions.

import { Type, type Static } from 'typebox';
import { Ok } from './http.ts';
import { RoomCapabilities } from './rooms.ts';

export const LiveKitTokenBody = Type.Object({
  roomId: Type.Optional(Type.String()),
  peerId: Type.Optional(Type.String()),
  sessionToken: Type.Optional(Type.String()),
  name: Type.Optional(Type.String())
});

export const LiveKitAdmission = Ok({
  capabilities: Type.Optional(RoomCapabilities),
  gateCredentialId: Type.String(),
  /** The LiveKit room name, which is not the VoiceRoom room id. */
  room: Type.String(),
  token: Type.String(),
  ttlSeconds: Type.Number(),
  /** The LiveKit gate URL, carrying the gate credential. */
  url: Type.String()
});
export type LiveKitAdmission = Static<typeof LiveKitAdmission>;

export const NativeVoiceStage = Type.Union([
  Type.Literal('off'),
  Type.Literal('internal-join'),
  Type.Literal('receive')
]);
export type NativeVoiceStage = Static<typeof NativeVoiceStage>;

export const NativeVoicePreference = Type.Union([Type.Literal('default'), Type.Literal('on'), Type.Literal('off')]);
export type NativeVoicePreference = Static<typeof NativeVoicePreference>;

export const VoiceReceiveEngine = Type.Union([Type.Literal('browser'), Type.Literal('native')]);
export type VoiceReceiveEngine = Static<typeof VoiceReceiveEngine>;

/** Stable renderer reasons; raw helper errors are kept in local logs. */
export const NativeVoiceFallbackReasonV1 = Type.Union([
  Type.Literal('admission_expired'),
  Type.Literal('admission_refused'),
  Type.Literal('admission_revoked'),
  Type.Literal('capability_failed'),
  Type.Literal('deafened_during_unmute'),
  Type.Literal('handoff_disconnected'),
  Type.Literal('handoff_failed'),
  Type.Literal('handoff_stalled'),
  Type.Literal('helper_fault'),
  Type.Literal('helper_stopped'),
  Type.Literal('mute_failed'),
  Type.Literal('mute_refused'),
  Type.Literal('preference_disabled'),
  Type.Literal('start_failed'),
  Type.Literal('start_refused'),
  Type.Literal('stats_stalled'),
  Type.Literal('transport_disconnected'),
  Type.Literal('track_volume_limit'),
  Type.Literal('unmute_failed'),
  Type.Literal('unmute_refused'),
  Type.Literal('unsupported_output'),
  Type.Literal('unsupported_volume'),
  Type.Literal('update_failed'),
  Type.Literal('update_refused')
]);
export const NativeVoiceFallbackReason = Type.Union([
  ...NativeVoiceFallbackReasonV1.anyOf,
  Type.Literal('admission_unreachable'),
  Type.Literal('renewal_unreachable')
]);
export type NativeVoiceFallbackReason = Static<typeof NativeVoiceFallbackReason>;
/**
 * Owner-mode reasons the reason union above cannot name. An API rejects a whole poll or leave over an
 * unknown enum value and strips unknown properties, so these travel beside it, in `cause`.
 */
export const NativeVoiceOwnerFallbackCause = Type.Union([
  Type.Literal('capture_failed'),
  Type.Literal('capture_interrupted'),
  Type.Literal('media_failed'),
  Type.Literal('output_lost'),
  Type.Literal('ownership_lost'),
  Type.Literal('processing_failed'),
  Type.Literal('realtime_disconnected'),
  Type.Literal('renewal_failed'),
  Type.Literal('snapshot_failed')
]);
export type NativeVoiceOwnerFallbackCause = Static<typeof NativeVoiceOwnerFallbackCause>;
/** What the server stores and staff read. */
export const NativeVoiceFailureReason = Type.Union([
  ...NativeVoiceFallbackReason.anyOf,
  ...NativeVoiceOwnerFallbackCause.anyOf
]);
export type NativeVoiceFailureReason = Static<typeof NativeVoiceFailureReason>;
/** A helper's public code, never its message. */
export const NativeVoiceFailureCode = Type.String({ pattern: '^[A-Za-z0-9_-]{1,64}$' });

export const NativeVoiceGeneration = Type.String({ pattern: '^[0-9a-f]{32}$' });
const NativeVoiceLeaseId = Type.String({ pattern: '^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$' });

export const NativeVoiceAdmissionBody = Type.Object({
  version: Type.Literal(1),
  roomId: Type.String({ pattern: '^[A-Za-z0-9_-]{3,48}$' }),
  peerId: Type.String({ pattern: '^[A-Za-z0-9_-]{8,80}$' }),
  sessionToken: Type.String({ pattern: '^[A-Za-z0-9_-]{32,128}$' }),
  generation: NativeVoiceGeneration
});
export type NativeVoiceAdmissionBody = Static<typeof NativeVoiceAdmissionBody>;

export const NativeVoiceRenewalBody = Type.Object({
  ...NativeVoiceAdmissionBody.properties,
  leaseId: NativeVoiceLeaseId
});
export type NativeVoiceRenewalBody = Static<typeof NativeVoiceRenewalBody>;

export const NativeVoiceAdmission = Ok({
  version: Type.Literal(1),
  identity: Type.String(),
  generation: NativeVoiceGeneration,
  leaseId: Type.Optional(NativeVoiceLeaseId),
  expiresAt: Type.Integer(),
  room: Type.String(),
  token: Type.String(),
  ttlSeconds: Type.Integer(),
  url: Type.String()
});
export type NativeVoiceAdmission = Static<typeof NativeVoiceAdmission>;

export const NativeVoiceRenewal = Ok({
  version: Type.Literal(1),
  leaseId: NativeVoiceLeaseId,
  expiresAt: Type.Integer(),
  token: Type.String()
});
export type NativeVoiceRenewal = Static<typeof NativeVoiceRenewal>;

const OwnerSeat = { ...NativeVoiceAdmissionBody.properties, version: Type.Literal(2) };
export const NativeVoiceOwnerStatusRequest = Type.Object(OwnerSeat);
export type NativeVoiceOwnerStatusRequest = Static<typeof NativeVoiceOwnerStatusRequest>;
export const NativeVoiceOwnerStatus = Ok({
  version: Type.Literal(2),
  leaseId: Type.Union([NativeVoiceLeaseId, Type.Null()]),
  operationId: Type.Union([NativeVoiceLeaseId, Type.Null()]),
  phase: Type.Union([
    Type.Literal('none'),
    Type.Literal('preparing'),
    Type.Literal('ready'),
    Type.Literal('granting'),
    Type.Literal('active'),
    Type.Literal('retiring'),
    Type.Literal('retired')
  ])
});
export type NativeVoiceOwnerStatus = Static<typeof NativeVoiceOwnerStatus>;
export const NativeVoiceOwnerRequest = Type.Object({
  ...OwnerSeat,
  operationId: NativeVoiceLeaseId,
  previousLeaseId: Type.Union([NativeVoiceLeaseId, Type.Null()]),
  target: Type.Union([Type.Literal('browser'), Type.Literal('native')])
});
export type NativeVoiceOwnerRequest = Static<typeof NativeVoiceOwnerRequest>;
export const NativeVoiceOwnerLeaseRequest = Type.Object({ ...OwnerSeat, leaseId: NativeVoiceLeaseId });
export type NativeVoiceOwnerLeaseRequest = Static<typeof NativeVoiceOwnerLeaseRequest>;
export const NativeVoiceOwnerRawVideoRequest = Type.Object({
  ...OwnerSeat,
  leaseId: NativeVoiceLeaseId,
  camera: Type.Boolean(),
  screen: Type.Boolean()
});
export type NativeVoiceOwnerRawVideoRequest = Static<typeof NativeVoiceOwnerRawVideoRequest>;
export const NativeVoiceOwnerAdmission = Ok({
  version: Type.Literal(2),
  leaseId: NativeVoiceLeaseId,
  identity: Type.String(),
  generation: NativeVoiceGeneration,
  operationId: NativeVoiceLeaseId,
  room: Type.String(),
  token: Type.String(),
  url: Type.String(),
  ttlSeconds: Type.Integer(),
  expiresAt: Type.Integer()
});
export type NativeVoiceOwnerAdmission = Static<typeof NativeVoiceOwnerAdmission>;
export const NativeVoiceOwnerAcknowledgement = Ok({
  version: Type.Literal(2),
  leaseId: NativeVoiceLeaseId,
  expiresAt: Type.Integer()
});
export type NativeVoiceOwnerAcknowledgement = Static<typeof NativeVoiceOwnerAcknowledgement>;

export const NativeVoiceMediaSource = Type.Union([
  Type.Literal('camera'),
  Type.Literal('screen_share'),
  Type.Literal('screen_share_audio')
]);
export type NativeVoiceMediaSource = Static<typeof NativeVoiceMediaSource>;
export const NativeVoiceMediaSources = Type.Array(NativeVoiceMediaSource, {
  minItems: 0,
  maxItems: 3,
  uniqueItems: true
});
const MediaSeat = {
  ...NativeVoiceAdmissionBody.properties,
  version: Type.Optional(Type.Literal(1)),
  leaseId: NativeVoiceLeaseId
};
export const NativeVoiceMediaRequest = Type.Object({
  ...MediaSeat,
  operationId: NativeVoiceLeaseId,
  sources: NativeVoiceMediaSources
});
export type NativeVoiceMediaRequest = Static<typeof NativeVoiceMediaRequest>;
export const NativeVoiceMediaLeaseRequest = Type.Object({ ...MediaSeat, mediaLeaseId: NativeVoiceLeaseId });
export type NativeVoiceMediaLeaseRequest = Static<typeof NativeVoiceMediaLeaseRequest>;
const MediaLease = {
  version: Type.Literal(1),
  ownerLeaseId: NativeVoiceLeaseId,
  mediaLeaseId: NativeVoiceLeaseId,
  expiresAt: Type.Integer()
};
export const NativeVoiceMediaAdmission = Ok({
  ...MediaLease,
  identity: Type.String(),
  room: Type.String(),
  url: Type.String(),
  token: Type.String(),
  sources: NativeVoiceMediaSources
});
export type NativeVoiceMediaAdmission = Static<typeof NativeVoiceMediaAdmission>;
export const NativeVoiceMediaAcknowledgement = Ok(MediaLease);
export type NativeVoiceMediaAcknowledgement = Static<typeof NativeVoiceMediaAcknowledgement>;
