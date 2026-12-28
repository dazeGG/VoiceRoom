// Every code an HTTP failure or a realtime `error` frame can carry. The API
// picks one for each refusal; the web shows the user a text it chooses for the
// code (apps/web src/lib/api/error-texts.ts), so wording lives on the client
// and a code the web does not know is a type error there.

import { Type } from 'typebox';

export const ERROR_CODES = [
  // Any route
  'invalid_request',
  'authentication_required',
  'forbidden',
  'not_found',
  'rate_limited',
  'internal_error',
  'cross_origin_rejected',
  'not_supported',
  'client_outdated',

  'call_not_found',

  // Account
  'account_not_found',
  'account_deleted',
  'account_already_deleted',
  'account_deletion_pending',
  'account_deletion_unavailable',
  'invalid_login',
  'login_taken',
  'password_too_short',
  'passwords_mismatch',
  'wrong_password',
  'wrong_current_password',
  'invalid_credentials',
  'invalid_recovery',
  'session_not_found',
  'current_session',
  'login_alert_not_found',

  // Avatar hats
  'hat_not_available',
  'hat_season_closed',
  'promo_code_not_found',
  'promo_code_already_used',

  // Friends and blocks
  'user_not_found',
  'invalid_user',
  'cannot_befriend_self',
  'friend_request_refused',
  'friend_request_not_found',
  'friend_request_rate_limited',
  'friend_not_found',
  'not_friends',
  'messages_closed',
  'calls_closed',
  'chat_cap_reached',
  'unanswered_cap_reached',
  'relationship_blocked',
  'cannot_block_user',
  'block_failed',
  'user_not_blocked',

  // Rooms, membership and moderation
  'room_not_found',
  'room_media_unavailable',
  'room_media_revision_conflict',
  'room_media_switch_cooldown',
  'room_gone',
  'invalid_room',
  'room_name_required',
  'static_room_requires_login',
  'room_create_rate_limited',
  'room_not_static',
  'room_forbidden',
  'room_full',
  'room_banned',
  'room_owner',
  'room_owner_cannot_leave',
  'room_leave_failed',
  'room_leave_unavailable',
  'static_room_quota',
  'temporary_room_quota',
  'room_delete_peer_cleanup_failed',
  'room_ban_peer_cleanup_failed',
  'room_ban_limit',
  'owner_required',
  'peer_not_found',
  'cannot_kick_owner',
  'cannot_ban_owner',
  'cannot_mute_owner',
  'server_mute_unsupported',
  'server_mute_unavailable',
  'ban_not_found',
  'invalid_ring_target',
  'call_disabled',
  'conversation_call_active',
  'call_rate_limited',
  'call_request_conflict',
  'invite_cooldown',
  'state_updates_require_websocket',
  'presence_or_login_required',
  'membership_required',
  'membership_unavailable',
  'membership_persist_failed',
  'credential_revoke_unavailable',
  'pow_required',
  'pow_invalid',
  'pow_expired',
  'pow_reused',

  // Voice admission
  'invalid_session',
  'not_in_room',
  'livekit_unconfigured',
  'livekit_gate_unavailable',
  'livekit_gate_principal_unavailable',
  'livekit_gate_credential_unavailable',
  'livekit_gate_revoke_unavailable',
  'livekit_gate_principal_missing',
  'native_voice_off',
  'native_voice_ineligible',
  'private_media_ineligible',
  'private_media_pending',
  'private_media_sources',
  'private_media_stale',
  'native_voice_stale',
  'native_voice_capacity',

  // Messages, history, reactions and pins
  'message_not_found',
  'message_not_visible',
  'empty_message',
  'invalid_message',
  'invalid_message_content',
  'invalid_mentions',
  'invalid_mention_target',
  'self_mention',
  'too_many_mentions',
  'mention_not_eligible',
  'creator_not_eligible',
  'invalid_attachments',
  'reply_unavailable',
  'idempotency_conflict',
  'idempotency_quota_exceeded',
  'message_rate_limited',
  'message_edit_forbidden',
  'message_delete_forbidden',
  'thread_not_found',
  'thread_forbidden',
  'invite_not_found',
  'invite_not_editable',
  'invite_already_answered',
  'not_invited',
  'invalid_action',
  'invalid_cursor',
  'invalid_read_cursor',
  'history_error',
  'invalid_conversation',
  'invalid_reaction',
  'invalid_reactor_query',
  'account_required',
  'pin_limit_reached',
  'pin_error',
  'reaction_error',

  // Notifications and push
  'invalid_notification_target',
  'temporary_room',
  'not_saved_room',
  'invalid_level',
  'push_disabled',
  'invalid_push_subscription',
  'invalid_push_endpoint',
  'push_endpoint_conflict',
  'push_registration_conflict',
  'push_rate_limited',
  'invalid_device_token',

  // Attachments and avatars
  'media_error',
  'media_uploads_disabled',
  'media_attachment_id_invalid',
  'media_not_found',
  'media_body_required',
  'media_byte_quota',
  'media_context_invalid',
  'media_invalid_image',
  'media_pending_limit',
  'media_pixel_limit',
  'media_rate_limit',
  'media_request_id_required',
  'media_retry_unavailable',
  'media_size_invalid',
  'media_size_mismatch',
  'media_state_conflict',
  'media_too_large',
  'media_type_mismatch',
  'media_type_unsupported',
  'media_diagnostics_invalid',
  'media_diagnostics_official_only',
  'avatar_field_required',
  'avatar_too_large',
  'upload_rate_limited',
  'image_not_found',

  // Reports to the operator
  'report_target_not_found',
  'report_own_message',
  'report_not_found',
  'platform_admin_required',

  // The administrator's account actions
  'account_blocked',
  'reserved_name',
  'cannot_moderate_admin',
  'confirmation_mismatch',
  'deletion_not_by_admin',
  'official_account',

  // Support inbox in the admin app
  'support_thread_not_found',
  'support_conversation_deleted',
  'r_test_closed',
  'support_thread_changed',

  // Staff roles and the admin app
  'staff_session_required',
  'staff_role_fixed',
  'staff_role_self',

  // Desktop app
  'desktop_release_unavailable',

  // Set by the web, never sent: a success body that does not match the route's contract
  'invalid_response',
  // Set by the web, never sent: a request that got no answer (offline, DNS, refused connection)
  'unavailable',

  // Realtime frames the server cannot read
  'invalid_json',
  'invalid_envelope',
  'invalid_payload',
  'unknown_type',
  'invalid_ping',
  'invalid_room_id',
  'invalid_peer_id',
  'invalid_session_token',
  'invalid_name',
  'invalid_media_kind',
  'invalid_user_id',
  'invalid_typing_activity',

  // Realtime voice: taking, changing and giving up a seat
  'invalid_join',
  'superseded_join',
  'reconnect_finalize_failed',
  'join_failed',
  'not_active_peer',
  'update_failed',
  'server_full',
  'credential_boundary_unavailable',
  'principal_unavailable',
  'revoke_failed'
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];
/** The schema of a code, for frames checked at runtime (the realtime `error` frame). */
export const ErrorCode = Type.Enum(ERROR_CODES);

/** Voice join and admission failures a retry cannot fix: the client stops and shows them. */
export const TERMINAL_JOIN_CODES: ReadonlySet<ErrorCode> = new Set<ErrorCode>([
  'authentication_required',
  'invalid_join',
  'invalid_session',
  'room_banned',
  'room_full',
  'room_not_found'
]);

/** Voice join and admission failures that clear up by themselves: the client tries again. */
export const RETRYABLE_JOIN_CODES: ReadonlySet<ErrorCode> = new Set<ErrorCode>([
  'livekit_gate_credential_unavailable',
  'livekit_gate_principal_unavailable',
  'livekit_gate_unavailable',
  'membership_persist_failed',
  'membership_unavailable',
  // The server only admits peers its roster knows; the realtime join that
  // puts the peer there can still be on its way.
  'not_in_room',
  // The previous seat is still being released, or a newer join replaced this one.
  'reconnect_finalize_failed',
  'superseded_join'
]);

const KNOWN = new Set<string>(ERROR_CODES);

export function isErrorCode(value: unknown): value is ErrorCode {
  return typeof value === 'string' && KNOWN.has(value);
}
