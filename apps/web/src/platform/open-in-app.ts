import type { Router } from 'vue-router';
import { isRecord } from '@voiceroom/shared/guards';
import { PRODUCTION_APP_HOST } from '@/shared/app-home';

export const APP_LINK_SCHEME = 'voiceroom';
export const DEV_APP_LINK_SCHEME = 'voiceroom-dev';

const IN_APP_NAVIGATION_KEY = 'voice-room:in-app-room-navigation';
type InAppRoomNavigation = 'created' | 'join' | 'return';
let initialNavigation: { path: string; reason: InAppRoomNavigation | '' } | undefined;

/**
 * Marks a reload onto /r/:id that the web app started itself (joining by code,
 * a room redirect), so the next page joins in the browser instead of offering
 * the desktop app for a link the user never clicked.
 */
export function markInAppRoomNavigation(reason: InAppRoomNavigation = 'return'): void {
  try {
    sessionStorage.setItem(IN_APP_NAVIGATION_KEY, reason);
  } catch {
    // Without storage the page offers the app once more; nothing breaks.
  }
}

function readReason(value: unknown): InAppRoomNavigation | '' {
  return value === 'created' || value === 'join' || value === 'return' ? value : '';
}

export async function pushInAppRoom(router: Router, roomId: string, reason: 'created' | 'join'): Promise<void> {
  const path = `/r/${encodeURIComponent(roomId)}`;
  // The update guard may turn this push into a document navigation.
  markInAppRoomNavigation(reason);
  const failure = await router.push({ path, state: { roomEntryPath: path, roomEntryReason: reason } });
  if (!failure) forgetStoredReason();
}

function forgetStoredReason(): void {
  try {
    sessionStorage.removeItem(IN_APP_NAVIGATION_KEY);
  } catch {
    // The router's history state still carries the reason.
  }
}

function readInAppRoomNavigation(): InAppRoomNavigation | '' {
  const path = window.location.pathname;
  const history: { readonly state: unknown } = window.history;
  const state = history.state;
  if (isRecord(state) && state.roomEntryPath === path) return readReason(state.roomEntryReason);

  // The legacy mark came from a document navigation and belongs to that room.
  if (!initialNavigation) {
    let reason: InAppRoomNavigation | '' = '';
    try {
      reason = readReason(sessionStorage.getItem(IN_APP_NAVIGATION_KEY));
    } catch {
      // A direct link still works without storage.
    }
    forgetStoredReason();
    initialNavigation = { path, reason };
  }
  return initialNavigation.path === path ? initialNavigation.reason : '';
}

export function consumeInAppRoomNavigation(): boolean {
  return Boolean(readInAppRoomNavigation());
}

export function initialRoomEntryReason(): InAppRoomNavigation | 'link' {
  const reason = readInAppRoomNavigation();
  if (reason) return reason;
  const navigation = performance.getEntriesByType('navigation')[0];
  if (navigation && 'type' in navigation && navigation.type !== 'navigate') return 'return';
  return 'link';
}

const PRODUCTION_HOSTS = new Set(['voiceroom.ru', 'www.voiceroom.ru', PRODUCTION_APP_HOST]);
const ROOM_ID_PATTERN = /^[A-Za-z0-9_-]{3,48}$/;

export interface OpenInAppSignals {
  desktopBridge: boolean;
  automated?: boolean | undefined;
  userAgent?: string | undefined;
  mobile?: boolean | undefined;
  maxTouchPoints?: number | undefined;
}

/** Production pages open the released app; every other host targets dev builds. */
export function resolveAppLinkScheme(hostname: string): string {
  return PRODUCTION_HOSTS.has(String(hostname || '').toLowerCase()) ? APP_LINK_SCHEME : DEV_APP_LINK_SCHEME;
}

export function buildAppRoomLink(roomId: string, hostname: string): string | null {
  if (!ROOM_ID_PATTERN.test(roomId)) return null;
  return `${resolveAppLinkScheme(hostname)}://r/${roomId}`;
}

/**
 * The desktop app exists for Windows and macOS only. Touch Macs are iPads in
 * desktop mode, the app itself never offers to open itself, and automated
 * browsers (navigator.webdriver) have no app to hand the link to.
 */
export function shouldOfferOpenInApp(signals: OpenInAppSignals): boolean {
  if (signals.desktopBridge || signals.automated === true || signals.mobile === true) return false;
  const userAgent = signals.userAgent || '';
  if (/Windows NT/.test(userAgent)) return true;
  return /Macintosh|Mac OS X/.test(userAgent) && (signals.maxTouchPoints ?? 0) <= 1;
}

export function readOpenInAppSignals(): OpenInAppSignals {
  if (typeof window === 'undefined') return { desktopBridge: false };
  const nav = window.navigator;
  return {
    automated: nav.webdriver === true,
    desktopBridge: Boolean(window.voiceRoomRuntime?.isDesktop),
    maxTouchPoints: nav.maxTouchPoints,
    mobile: typeof nav.userAgentData?.mobile === 'boolean' ? nav.userAgentData.mobile : undefined,
    userAgent: nav.userAgent
  };
}

/**
 * Hands the link to the OS. Browsers without a registered handler silently
 * ignore it; Firefox would replace the page with an error, so it gets a hidden
 * frame instead of a top-level navigation.
 */
export function launchAppLink(
  url: string,
  target: {
    document: Pick<Document, 'createElement' | 'body'>;
    location: Pick<Location, 'href'>;
    navigator: Pick<Navigator, 'userAgent'>;
  } = window
): void {
  if (/Firefox\//.test(target.navigator.userAgent)) {
    const frame = target.document.createElement('iframe');
    frame.hidden = true;
    frame.src = url;
    target.document.body.appendChild(frame);
    setTimeout(() => frame.remove(), 2000);
    return;
  }
  target.location.href = url;
}
