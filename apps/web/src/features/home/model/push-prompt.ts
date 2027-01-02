// A phone gets messages only through push, so its lobby offers what that takes:
// installing the app first (the home screen steps on iPhone, the browser's own
// dialog on Android), or the permission itself.

import { isDesktopBoundaryBlocked } from '@/platform/desktop-boundary';
import { canInstallApp, installedFromThisTab, installPromptMayFollow } from '@/platform/install-prompt';
import { installDeclined, installEarned, legacyPromptSnoozed, PROMPT_QUIET_MS } from '@/shared/install-offer';
import { signedInWithPasswordThisVisit } from '@/shared/password-sign-in';
import { readStorage, writeStorage } from '@/shared/storage';
import type { usePushNotificationsStore } from './push-notifications.store';

export type PushPromptKind = 'install' | 'native-install' | 'permission';

const SNOOZED_KEY = 'voiceroom.notification-prompt-snoozed-at';

/** The permission prompt comes back after a week; a declined install does not (shared/install-offer.ts). */
export function snoozePushPrompt(now: number = Date.now()): void {
  writeStorage(SNOOZED_KEY, String(now));
}

/** Closed within the last week. */
export function pushPromptSnoozed(now: number = Date.now()): boolean {
  return now - Number(readStorage(SNOOZED_KEY) ?? 0) < PROMPT_QUIET_MS || legacyPromptSnoozed(now);
}

/** What the phone still needs before push works; null when nothing, or not yet. */
export function duePushPrompt(
  push: ReturnType<typeof usePushNotificationsStore>,
  now: number = Date.now()
): PushPromptKind | null {
  if (!push.loaded || !isDesktopBoundaryBlocked()) return null;
  if (!installDeclined(now)) {
    const install = push.needsHomeScreen ? 'install' : canInstallApp() ? 'native-install' : null;
    // The offer waits for a first message or call, and the permission prompt does not go ahead of it.
    if (install) return installEarned() ? install : null;
    if (installPromptMayFollow()) return null;
  }
  if (installedFromThisTab() || signedInWithPasswordThisVisit() || pushPromptSnoozed(now)) return null;
  const canAsk = push.supported && push.serverEnabled && !push.active;
  return canAsk && Notification.permission === 'default' ? 'permission' : null;
}
