// The automatic offer to install the app on a phone: what earns it in this
// browser (a first sent message or a finished call) and the answer that ends it.

import { customRef } from 'vue';
import { pushNeedsHomeScreen } from '@/platform/ios-home-screen';
import { readStorage, writeStorage } from '@/shared/storage';

const EARNED_KEY = 'voiceroom.install-earned';
const DECLINED_KEY = 'voiceroom.install-declined';
/** Earlier versions kept one weekly snooze here for both phone prompts. Only read now. */
const LEGACY_SNOOZE_KEY = 'voiceroom.push-prompt-snoozed-at';
export const PROMPT_QUIET_MS = 7 * 24 * 60 * 60 * 1000;

// Storage is not reactive: setting this tells a mounted lobby to read it again.
const earned = customRef<boolean>((track, trigger) => ({
  get() {
    track();
    return readStorage(EARNED_KEY) !== null;
  },
  set() {
    writeStorage(EARNED_KEY, '1');
    trigger();
  }
}));

export function markInstallEarned(): void {
  if (!earned.value) earned.value = true;
}

/** False when storage is unavailable, so nothing is offered. Reactive. */
export function installEarned(): boolean {
  return earned.value;
}

/** Declined or closed: the offer is not made again by itself. */
export function declineInstall(): void {
  writeStorage(DECLINED_KEY, '1');
}

/** A prompt closed by an earlier version, within the last week. */
export function legacyPromptSnoozed(now: number = Date.now()): boolean {
  return now - Number(readStorage(LEGACY_SNOOZE_KEY) ?? 0) < PROMPT_QUIET_MS;
}

export function installDeclined(now: number = Date.now()): boolean {
  if (readStorage(DECLINED_KEY) !== null) return true;
  if (readStorage(LEGACY_SNOOZE_KEY) === null) return false;
  // In an iPhone tab the old record can only be about installing. Elsewhere it
  // was the permission prompt: installing just waits out that week.
  return pushNeedsHomeScreen() || legacyPromptSnoozed(now);
}
