import { APP_HOME as LEGACY_APP_HOME } from '@voiceroom/shared/app-home';

export { LEGACY_APP_HOME };
export { START_ROOM_QUERY } from '@voiceroom/shared/app-home';

export const PRODUCTION_APP_HOST = 'app.voiceroom.ru';
const ROOT_APP_HOSTS = new Set([PRODUCTION_APP_HOST, 'app.dev.voiceroom.ru']);

// Dedicated app hosts own their root. Existing single-origin installs
// keep /app so their public home page and existing links stay available.
export function appHomeForHost(hostname: string): '/' | typeof LEGACY_APP_HOME {
  return ROOT_APP_HOSTS.has(hostname.toLowerCase()) ? '/' : LEGACY_APP_HOME;
}

// Pages that mount the lobby or a room, so a notification they accept can open.
// Privacy, terms, licenses and the widget configurator do not: a click there
// would sit until it expired. Login and register render the home page, which
// mounts the lobby for an account and sends a new sign-in on to it.
// On a shared host `/` is the public site, so a window there is not the app.
const WEB_APP_PATH = /^\/(?:app|r\/[^/]+|login|register)\/?$/;

export function isWebAppPage(url: URL): boolean {
  const path = url.pathname;
  if (appHomeForHost(url.hostname) === '/' && (path === '/' || path === '')) return true;
  return WEB_APP_PATH.test(path);
}

export const APP_HOME = appHomeForHost(globalThis.location?.hostname ?? '');

export const DM_CALL_CHAT_HASH = '#chat';

export function dmPath(peerId: string): string {
  return `${APP_HOME}?dm=${encodeURIComponent(peerId)}`;
}
