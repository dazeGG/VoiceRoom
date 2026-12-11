import { defineStore } from 'pinia';
import { computed, ref } from 'vue';
import { readStorage, writeStorage } from '@/shared/storage';
import { MAX_TIMER_MS } from '@/shared/season/midnight';
import { isNewYearSeason, isNewYearWindow, nextNewYearBoundary } from '@/shared/season/new-year';

export const DOCK_AUTOHIDE_STORAGE_KEY = 'voiceroom.dockAutoHide';
export const GUEST_DOCK_AUTOHIDE_STORAGE_KEY = 'voiceroom.guestDockAutoHide';
export const NEW_YEAR_DECOR_STORAGE_KEY = 'voiceroom.newYearDecor';

export const useAppearanceStore = defineStore('appearance', () => {
  const dockAutoHide = ref(false);
  const guestDockAutoHide = ref(false);
  // Read at creation, not only in initAppearance: the first paint must already honour a saved "off".
  const newYearSeason = ref(isNewYearSeason());
  const newYearEventActive = ref(isNewYearWindow(new Date()));
  const newYearDecor = ref(readStorage(NEW_YEAR_DECOR_STORAGE_KEY) !== 'false');
  /** The festive layer (garland, snow, tree, hat on the mascot) shows: in season and not switched off. */
  const festiveDecor = computed(() => newYearSeason.value && newYearDecor.value);

  function initAppearance(): void {
    dockAutoHide.value = readStorage(DOCK_AUTOHIDE_STORAGE_KEY) === 'true';
    guestDockAutoHide.value = readStorage(GUEST_DOCK_AUTOHIDE_STORAGE_KEY) === 'true';
    newYearSeason.value = isNewYearSeason();
    newYearDecor.value = readStorage(NEW_YEAR_DECOR_STORAGE_KEY) !== 'false';
  }

  function observeNewYearEvent(): () => void {
    let timer: ReturnType<typeof setTimeout> | undefined;

    function refresh(): void {
      clearTimeout(timer);
      const now = new Date();
      newYearEventActive.value = isNewYearWindow(now);
      newYearSeason.value = isNewYearSeason(now);
      const boundary = nextNewYearBoundary(now);
      if (boundary) timer = setTimeout(refresh, Math.min(boundary.getTime() - now.getTime(), MAX_TIMER_MS));
    }

    refresh();
    document.addEventListener('visibilitychange', refresh);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }

  function setDockAutoHide(enabled: boolean): void {
    dockAutoHide.value = enabled;
    writeStorage(DOCK_AUTOHIDE_STORAGE_KEY, String(enabled));
  }

  function setGuestDockAutoHide(enabled: boolean): void {
    guestDockAutoHide.value = enabled;
    writeStorage(GUEST_DOCK_AUTOHIDE_STORAGE_KEY, String(enabled));
  }

  function setNewYearDecor(enabled: boolean): void {
    newYearDecor.value = enabled;
    writeStorage(NEW_YEAR_DECOR_STORAGE_KEY, String(enabled));
  }

  return {
    dockAutoHide,
    guestDockAutoHide,
    newYearSeason,
    newYearEventActive,
    newYearDecor,
    festiveDecor,
    initAppearance,
    observeNewYearEvent,
    setDockAutoHide,
    setGuestDockAutoHide,
    setNewYearDecor
  };
});
