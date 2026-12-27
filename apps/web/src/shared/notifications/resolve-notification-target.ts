// A private-call notification names the call, not the conversation. The page
// asks which person it was only after the window has accepted the click.

import { peerFromCallLookup, type NotificationTarget } from '@voiceroom/shared/notification-target';

/** A private call becomes its DM, or home when the peer cannot be known. */
export async function resolveNotificationTarget(target: NotificationTarget): Promise<NotificationTarget> {
  if (target.kind !== 'private-call') return target;
  try {
    const response = await fetch(`/api/call-rings/notification/${encodeURIComponent(target.callId)}`, {
      cache: 'no-store'
    });
    const result: unknown = response.ok ? await response.json() : null;
    const peerId = peerFromCallLookup(result);
    if (peerId) return { kind: 'dm', peerId };
  } catch {
    // Signed out or offline: home, and nothing is joined.
  }
  return { kind: 'home' };
}
