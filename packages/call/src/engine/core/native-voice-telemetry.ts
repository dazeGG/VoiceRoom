// What the call's polls and its leave say of native voice, shared by the receive companion and the owner.
// Cumulative for one call. Nothing here may throw: it runs ahead of teardown and the microphone cutoff.
import type { NativeVoiceTelemetry } from '@voiceroom/shared/contracts/realtime';
import type {
  NativeVoiceFailureReason,
  NativeVoiceFallbackReason,
  NativeVoiceOwnerFallbackCause
} from '@voiceroom/shared/contracts/admission';

// The nearest reason an API that predates the causes accepts.
const APPROXIMATE: Record<NativeVoiceOwnerFallbackCause, NativeVoiceFallbackReason> = {
  capture_failed: 'update_failed',
  capture_interrupted: 'update_failed',
  media_failed: 'update_failed',
  output_lost: 'unsupported_output',
  ownership_lost: 'admission_revoked',
  processing_failed: 'update_failed',
  realtime_disconnected: 'transport_disconnected',
  renewal_failed: 'admission_refused',
  snapshot_failed: 'update_failed'
};

let telemetry: NativeVoiceTelemetry | undefined;

const isCause = (reason: NativeVoiceFailureReason): reason is NativeVoiceOwnerFallbackCause =>
  Object.hasOwn(APPROXIMATE, reason);

export function safeNativeVoiceCode(code: unknown): string | undefined {
  return typeof code === 'string' && /^[\w-]{1,64}$/.test(code) ? code : undefined;
}

export function nativeVoiceTelemetryForReport(): NativeVoiceTelemetry | undefined {
  return telemetry;
}

export function noteNativeVoiceStarted(): void {
  telemetry = { ...telemetry, started: true };
}

export function noteNativeVoiceHandedOff(): void {
  telemetry = { ...telemetry, handedOff: true };
}

/** Keeps the call's first failure: what follows it is usually its consequence. */
export function noteNativeVoiceFailure(reason: NativeVoiceFailureReason, code?: unknown): void {
  if (telemetry?.fallback) return;
  const safe = safeNativeVoiceCode(code);
  telemetry = {
    ...telemetry,
    ...(isCause(reason) ? { fallback: APPROXIMATE[reason], cause: reason } : { fallback: reason }),
    ...(safe && { code: safe })
  };
}

export function resetNativeVoiceTelemetry(): void {
  telemetry = undefined;
}
