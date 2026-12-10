import { defineStore } from 'pinia';
import { computed, ref, shallowRef } from 'vue';
import { isHatId, type HatId } from '@voiceroom/shared/contracts/hats';
import { useSessionStore } from '@/features/auth/session.store';
import { isNewYearSeason } from '@/shared/season/new-year';
import { readStorage, removeStorage, writeStorage } from '@/shared/storage';
import { useHatSectionStore } from './hat-section.store';

/** The one thing kept across the reload after registering: the hat the guest chose. */
export const PENDING_GUEST_HAT_KEY = 'voiceroom.guestHat';
/** A hat left in storage by a registration that never happened is forgotten after this long. */
const PENDING_TTL_MS = 30 * 60 * 1000;

function readPending(now: number): HatId | null {
  const raw = readStorage(PENDING_GUEST_HAT_KEY);
  if (!raw) return null;
  try {
    const stored: unknown = JSON.parse(raw);
    if (typeof stored === 'object' && stored !== null && 'hat' in stored && 'at' in stored) {
      const { hat, at } = stored;
      if (typeof hat === 'string' && isHatId(hat) && typeof at === 'number' && now - at < PENDING_TTL_MS) return hat;
    }
  } catch {
    // A damaged value is the same as none.
  }
  removeStorage(PENDING_GUEST_HAT_KEY);
  return null;
}

/**
 * A guest's hat try-on. Nothing here reaches the server: the tried hat shows on the guest's own
 * tile only while the popover is open, and a guest in the season sees the ghost hat otherwise.
 * Choosing «Создать аккаунт и надеть» stores that one hat for the reload after registering.
 */
export const useGuestTryOnStore = defineStore('guest-try-on', () => {
  const session = useSessionStore();
  const section = useHatSectionStore();

  const open = ref(false);
  const hat = ref<HatId>('santa');
  /** The last hat tried on, for the leave screen. */
  const lastTried = ref<HatId | null>(null);
  const pending = ref<HatId | null>(readPending(Date.now()));
  const registerHandler = shallowRef<(() => void) | null>(null);

  /** A signed-out visitor in the season (or under the dev override). */
  const available = computed(() => session.loaded && !session.user && isNewYearSeason());
  /** What the guest's own tile wears: the tried hat while the popover is open, the ghost otherwise. */
  const tileHat = computed<HatId | 'ghost'>(() => (open.value ? hat.value : 'ghost'));

  function openTryOn(): void {
    if (!available.value) return;
    hat.value = lastTried.value ?? hat.value;
    lastTried.value = hat.value;
    open.value = true;
  }

  function setOpen(next: boolean): void {
    if (next) openTryOn();
    else open.value = false;
  }

  function pick(next: HatId): void {
    hat.value = next;
    lastTried.value = next;
  }

  /** «Создать аккаунт и надеть»: keeps the chosen hat and opens the registration. */
  function startRegistration(): void {
    writeStorage(PENDING_GUEST_HAT_KEY, JSON.stringify({ hat: hat.value, at: Date.now() }));
    pending.value = hat.value;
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
    const stored = readPending(Date.now());
    discardPending();
    return stored;
  }

  /** Whoever hosts the registration dialog registers here; the hat hint's link opens the try-on once it is set. */
  function setRegisterHandler(handler: (() => void) | null): void {
    registerHandler.value = handler;
  }

  function install(): () => void {
    section.setGuestTryOn(openTryOn);
    return () => section.setGuestTryOn(null);
  }

  return {
    open,
    hat,
    lastTried,
    pending,
    available,
    tileHat,
    openTryOn,
    setOpen,
    pick,
    startRegistration,
    discardPending,
    takePending,
    setRegisterHandler,
    install
  };
});
