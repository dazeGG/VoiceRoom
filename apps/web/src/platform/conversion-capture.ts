import type { Router } from 'vue-router';
import { SITE_CTA_QUERY, type EntrySource } from '@voiceroom/shared/contracts/metrics';
import { normalizeRoomId } from '@voiceroom/shared/validation';
import { reportConversion } from '@/api/metrics-conversion';
import { APP_HOME, LEGACY_APP_HOME, START_ROOM_QUERY } from '@/shared/app-home';
import { isShallowNavigation } from '@/shared/utils/shallow-routing';
import { isAppVisible, onAppVisibilityChange } from './app-visibility';
import { isDesktopBoundaryAllowed } from './desktop-boundary';
import { initialRoomEntryReason } from './open-in-app';

const RETURN_AFTER_MS = 30 * 60_000;
const CAMPAIGNS = new Set(['community', 'partner', 'launch']);
let captureLink: ((roomId: string) => void) | undefined;

/** The desktop shell supplies the link before the lobby mirrors the voice URL. */
export function captureDesktopRoomLink(roomId: string): void {
  captureLink?.(roomId);
}

export function foregroundEntrySource(url: URL, referrer: string, desktop: boolean, roomId: string): EntrySource {
  if (roomId) return 'invite';
  if (desktop) return 'desktop';
  if (
    url.searchParams.get(SITE_CTA_QUERY.key) === SITE_CTA_QUERY.value ||
    url.searchParams.get('start') === START_ROOM_QUERY.start
  )
    return 'public_site_cta';
  if (CAMPAIGNS.has(url.searchParams.get('utm_campaign') ?? '')) return 'campaign';
  if (!referrer && !url.search && !url.hash && (url.pathname === APP_HOME || url.pathname === LEGACY_APP_HOME)) {
    return 'direct';
  }
  return 'unknown';
}

export function startConversionCapture(router: Router): () => void {
  const initialUrl = new URL(window.location.href);
  const referrer = document.referrer;
  // Legal pages and 404s do not load the product, even at the same origin.
  // A phone on a desktop-only screen makes no API call at all.
  const allowed = () => {
    const route = router.currentRoute.value.meta.routeId;
    if (route === LEGACY_APP_HOME || route === '/r/[roomId]') return true;
    return (route === '/register' || route === '/login' || route === '/widgets') && isDesktopBoundaryAllowed();
  };
  let first = true;
  let hiddenAt = isAppVisible()
    ? Infinity
    : (performance.getEntriesByType('visibility-state').findLast((entry) => entry.name === 'hidden')?.startTime ??
      performance.now());
  let pendingRoom = '';
  let initial = true;

  function foreground() {
    if (!isAppVisible() || !allowed()) return;
    if (first) {
      first = false;
      const source = foregroundEntrySource(
        initialUrl,
        referrer,
        window.voiceRoomRuntime?.isDesktop === true,
        pendingRoom
      );
      reportConversion({ kind: 'sighting', source, ...(pendingRoom && { roomId: pendingRoom }) });
    } else {
      if (pendingRoom) reportConversion({ kind: 'link_open', roomId: pendingRoom });
      if (performance.now() - hiddenAt >= RETURN_AFTER_MS) reportConversion({ kind: 'sighting' });
    }
    hiddenAt = Infinity;
    pendingRoom = '';
  }

  function captureRoute() {
    const route = router.currentRoute.value;
    if (!route.matched.length) return;
    if (initial) {
      initial = false;
      if (route.meta.routeId === '/r/[roomId]' && !isShallowNavigation(route) && initialRoomEntryReason() === 'link') {
        pendingRoom = normalizeRoomId(route.params.roomId);
      }
    } else if (pendingRoom && !isShallowNavigation(route) && normalizeRoomId(route.params.roomId) !== pendingRoom) {
      pendingRoom = '';
    }
    foreground();
  }

  const openLink = (roomId: string) => {
    pendingRoom = normalizeRoomId(roomId);
    foreground();
  };
  captureLink = openLink;
  const stopRouter = router.afterEach((_to, _from, failure) => {
    if (!failure) captureRoute();
  });
  const stopVisibility = onAppVisibilityChange((visible) => {
    if (visible) foreground();
    else hiddenAt = performance.now();
  });
  captureRoute();
  return () => {
    if (captureLink === openLink) captureLink = undefined;
    stopRouter();
    stopVisibility();
  };
}
