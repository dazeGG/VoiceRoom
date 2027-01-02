// A phone browser that can install the site itself (Chromium on Android) hands
// that out through one event, which may fire before any page able to offer it is
// mounted: it is caught at startup and kept until someone taps «Установить».
// iPhones have no such event; see ios-home-screen.ts.

import { ref, shallowRef } from 'vue';
import { isDesktopBoundaryBlocked } from './desktop-boundary';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<unknown>;
  readonly userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

declare global {
  interface WindowEventMap {
    beforeinstallprompt: BeforeInstallPromptEvent;
  }
}

/** How long after the page has loaded the event may still be on its way. */
const ARRIVAL_MS = 5000;

const deferred = shallowRef<BeforeInstallPromptEvent | null>(null);
const awaited = ref(false);
const installedHere = ref(false);

export function isInstalledApp(): boolean {
  return window.matchMedia?.('(display-mode: standalone)').matches ?? false;
}

/** Starts listening; main.ts calls it before the app mounts. Returns what stops it. */
export function captureInstallPrompt(): () => void {
  deferred.value = null;
  installedHere.value = false;
  awaited.value = isDesktopBoundaryBlocked() && 'onbeforeinstallprompt' in window && !isInstalledApp();

  let timer: ReturnType<typeof setTimeout> | undefined;
  const expectSoon = (): void => {
    timer = setTimeout(() => (awaited.value = false), ARRIVAL_MS);
  };
  const keep = (event: BeforeInstallPromptEvent): void => {
    // A desktop browser keeps its own install control.
    if (!isDesktopBoundaryBlocked()) return;
    event.preventDefault();
    deferred.value = event;
  };
  const installed = (): void => {
    deferred.value = null;
    installedHere.value = true;
  };

  window.addEventListener('beforeinstallprompt', keep);
  window.addEventListener('appinstalled', installed);
  if (awaited.value) {
    if (document.readyState === 'complete') expectSoon();
    else window.addEventListener('load', expectSoon, { once: true });
  }
  return () => {
    clearTimeout(timer);
    window.removeEventListener('beforeinstallprompt', keep);
    window.removeEventListener('appinstalled', installed);
    window.removeEventListener('load', expectSoon);
  };
}

/** The browser's install dialog can be opened now. Reactive. */
export function canInstallApp(): boolean {
  return deferred.value !== null && !isInstalledApp();
}

/** No event yet, but the browser may still hand one out. Reactive. */
export function installPromptMayFollow(): boolean {
  return awaited.value && deferred.value === null;
}

/** The app was installed from this tab, so its own first launch asks for the rest. Reactive. */
export function installedFromThisTab(): boolean {
  return installedHere.value;
}

/** Opens the browser's install dialog. The captured event works once. */
export async function installApp(): Promise<'accepted' | 'dismissed' | 'unavailable'> {
  const event = deferred.value;
  if (!event) return 'unavailable';
  deferred.value = null;
  try {
    await event.prompt();
    const { outcome } = await event.userChoice;
    if (outcome === 'accepted') installedHere.value = true;
    return outcome;
  } catch {
    return 'unavailable';
  }
}
