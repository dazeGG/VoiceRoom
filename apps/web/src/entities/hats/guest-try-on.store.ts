import { defineStore } from 'pinia';
import { computed, ref, shallowRef } from 'vue';
import { isHatId, type HatId } from '@voiceroom/shared/contracts/hats';
import type { AvatarHatKind } from '@voiceroom/ui-kit/components';
import { useSessionStore } from '@/features/auth/session.store';
import { seasonNow } from '@/shared/season/clock';
import { isNewYearSeason } from '@/shared/season/new-year';
import { readStorage, removeStorage, writeStorage } from '@/shared/storage';
import { guestNightEnd, guestNightStage, msUntilGuestNightChange } from './guest-night';
import { useHatSectionStore } from './hat-section.store';

/** The one thing kept across the reload after registering: the hat the guest chose. */
export const PENDING_GUEST_HAT_KEY = 'voiceroom.guestHat';
/** A hat left in storage by a registration that never happened is forgotten after this long. */
const PENDING_TTL_MS = 30 * 60 * 1000;

/**
 * «Новогодняя ночь» chosen on 31 December or in the night waits until 8:00: the guest may
 * register and only come back to a call just before the night ends.
 */
function pendingUntil(hat: HatId, at: number): number {
  const until = at + PENDING_TTL_MS;
  return hat === 'midnight' && guestNightStage(new Date(at)) ? Math.max(until, guestNightEnd()) : until;
}

function readPending(now: number): HatId | null {
  const raw = readStorage(PENDING_GUEST_HAT_KEY);
  if (!raw) return null;
  try {
    const stored: unknown = JSON.parse(raw);
    if (typeof stored === 'object' && stored !== null && 'hat' in stored && 'at' in stored) {
      const { hat, at } = stored;
      if (typeof hat === 'string' && isHatId(hat) && typeof at === 'number' && now < pendingUntil(hat, at)) return hat;
    }
  } catch {
    // A damaged value is the same as none.
  }
  removeStorage(PENDING_GUEST_HAT_KEY);
  return null;
}

/**
 * A guest's hat try-on. Nothing here reaches the server: the tried hat shows on the guest's own
 * tile only while the popover is open, and a guest in the season sees a ghost hat otherwise, the
 * «Новогодняя ночь» one on 31 December and in the night. Registering from an offer stores one hat
 * for the reload.
 */
export const useGuestTryOnStore = defineStore('guest-try-on', () => {
  const session = useSessionStore();
  const section = useHatSectionStore();

  const open = ref(false);
  const hat = ref<HatId>('santa');
  /** The last hat tried on, for the leave screen. */
  const lastTried = ref<HatId | null>(null);
  const pending = ref<HatId | null>(readPending(seasonNow().getTime()));
  /** The hat the guest chose in the popover, over the one it would open on. */
  const picked = ref<HatId | null>(null);
  /** Kept current while the room page is up (`install`). */
  const night = ref(guestNightStage(seasonNow()));
  /** The midnight offer is on screen: it is the one prompt, so the tile offers nothing. */
  const promptUp = ref(false);
  const registerHandler = shallowRef<(() => void) | null>(null);

  /** A signed-out visitor in the season (or under the dev override). */
  const available = computed(() => session.loaded && !session.user && isNewYearSeason());
  /** Whether the guest's own tile carries the ghost and «Примерить шапку». */
  const onTile = computed(() => available.value && !promptUp.value);
  /** What the guest's own tile wears: the tried hat while the popover is open, a ghost otherwise. */
  const tileHat = computed<AvatarHatKind>(() => {
    if (open.value) return hat.value;
    return night.value ? 'ghost-midnight' : 'ghost';
  });

  function openTryOn(): void {
    if (!onTile.value) return;
    hat.value = picked.value ?? (night.value ? 'midnight' : 'santa');
    lastTried.value = hat.value;
    open.value = true;
  }

  function setOpen(next: boolean): void {
    if (next) openTryOn();
    else open.value = false;
  }

  function pick(next: HatId): void {
    hat.value = next;
    picked.value = next;
    lastTried.value = next;
  }

  /** Keeps a hat for the reload after registering. */
  function keepPending(chosen: HatId): void {
    writeStorage(PENDING_GUEST_HAT_KEY, JSON.stringify({ hat: chosen, at: seasonNow().getTime() }));
    pending.value = chosen;
  }

  /** «Создать аккаунт и надеть»: keeps the chosen hat and opens the registration. */
  function startRegistration(): void {
    keepPending(hat.value);
    open.value = false;
    registerHandler.value?.();
  }

  /** The registration dialog closed without an account: nothing is waiting to be worn. */
  function discardPending(): void {
    removeStorage(PENDING_GUEST_HAT_KEY);
    pending.value = null;
  }

  /** The hat waiting to be claimed after the reload, forgotten at once. */
  function takePending(): HatId | null {
    const stored = readPending(seasonNow().getTime());
    discardPending();
    return stored;
  }

  /** Whoever hosts the registration dialog registers here; the hat hint's link opens the try-on once it is set. */
  function setRegisterHandler(handler: (() => void) | null): void {
    registerHandler.value = handler;
  }

  function setPromptUp(up: boolean): void {
    promptUp.value = up;
    if (up) open.value = false;
  }

  /** Moves `night` on at its boundaries, and again when a tab that slept comes back. */
  function followNight(): () => void {
    let timer: ReturnType<typeof setTimeout> | undefined;
    function refresh(): void {
      clearTimeout(timer);
      const now = seasonNow();
      night.value = guestNightStage(now);
      const wait = msUntilGuestNightChange(now);
      if (wait !== undefined) timer = setTimeout(refresh, wait);
    }
    refresh();
    document.addEventListener('visibilitychange', refresh);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }

  function install(): () => void {
    section.setGuestTryOn(openTryOn);
    const stop = followNight();
    return () => {
      stop();
      section.setGuestTryOn(null);
    };
  }

  return {
    open,
    hat,
    lastTried,
    pending,
    night,
    promptUp,
    available,
    onTile,
    tileHat,
    openTryOn,
    setOpen,
    pick,
    keepPending,
    startRegistration,
    setPromptUp,
    discardPending,
    takePending,
    setRegisterHandler,
    install
  };
});
