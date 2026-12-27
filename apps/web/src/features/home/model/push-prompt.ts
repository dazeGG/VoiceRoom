// A phone gets messages only through push, so its lobby offers it once: how to
// put the site on the home screen (iPhone), or the permission itself.

import { isDesktopBoundaryBlocked } from '@/platform/desktop-boundary';
import { readStorage, writeStorage } from '@/shared/storage';
import type { usePushNotificationsStore } from './push-notifications.store';

export type PushPromptKind = 'install' | 'permission';

const SNOOZED_KEY = 'voiceroom.push-prompt-snoozed-at';
const QUIET_MS = 7 * 24 * 60 * 60 * 1000;

export function snoozePushPrompt(now: number = Date.now()): void {
  writeStorage(SNOOZED_KEY, String(now));
}

/** Closed within the last week. */
export function pushPromptSnoozed(now: number = Date.now()): boolean {
  return now - Number(readStorage(SNOOZED_KEY) ?? 0) < QUIET_MS;
}

/** What the phone still needs before push works; null when nothing, or when asked recently. */
export function duePushPrompt(
  push: ReturnType<typeof usePushNotificationsStore>,
  now: number = Date.now()
): PushPromptKind | null {
  if (!push.loaded || !isDesktopBoundaryBlocked()) return null;
  if (pushPromptSnoozed(now)) return null;
  if (push.needsHomeScreen) return 'install';
  const canAsk = push.supported && push.serverEnabled && !push.active;
  return canAsk && Notification.permission === 'default' ? 'permission' : null;
}
