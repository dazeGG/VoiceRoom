// The address a cold start opens. On a shared host that is the app (/app),
// never the public site at /.

import type { NotificationTarget } from '@voiceroom/shared/notification-target';
import { appHomeForHost } from '../app-home';

/** Path and query the app router can push. A cold start turns this into an absolute URL. */
export function notificationPath(target: NotificationTarget, origin: string): string {
  // /r/<id> is the room on every host. A shared host does not prefix it with /app.
  if (target.kind === 'room') return `/r/${encodeURIComponent(target.roomId)}`;
  const base = new URL(origin);
  const url = new URL(appHomeForHost(base.hostname), base.origin);
  if (target.kind === 'dm') url.searchParams.set('dm', target.peerId);
  else if (target.kind === 'room-message') {
    url.searchParams.set('room', target.roomId);
    url.searchParams.set('message', target.messageId);
  } else if (target.kind === 'private-call') url.searchParams.set('call', target.callId);
  return `${url.pathname}${url.search}`;
}

export function notificationHref(target: NotificationTarget, origin: string): string {
  return new URL(notificationPath(target, origin), origin).href;
}
