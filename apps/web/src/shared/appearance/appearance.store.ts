import { defineStore } from 'pinia';
import { computed, ref, watch } from 'vue';
import { setDecorMotion } from '@voiceroom/ui-kit/decor-motion';
import { readStorage, writeStorage } from '@/shared/storage';
import { seasonNow } from '@/shared/season/clock';
import { MAX_TIMER_MS } from '@/shared/season/midnight';
import { isNewYearSeason, isNewYearWindow, nextNewYearBoundary } from '@/shared/season/new-year';

export const DOCK_AUTOHIDE_STORAGE_KEY = 'voiceroom.dockAutoHide';
export const GUEST_DOCK_AUTOHIDE_STORAGE_KEY = 'voiceroom.guestDockAutoHide';
export const NEW_YEAR_DECOR_STORAGE_KEY = 'voiceroom.newYearDecor';
export const DECOR_ANIMATIONS_STORAGE_KEY = 'voiceroom.decorAnimations';
export const ANIMATIONS_NOTICE_STORAGE_KEY = 'voiceroom.animationsNoticeHidden';

export const useAppearanceStore = defineStore('appearance', () => {
  const dockAutoHide = ref(false);
  const guestDockAutoHide = ref(false);
  // Read at creation, not only in initAppearance: the first paint must already honour a saved "off".
  const newYearSeason = ref(isNewYearSeason());
  const newYearEventActive = ref(isNewYearWindow(seasonNow()));
  const newYearDecor = ref(readStorage(NEW_YEAR_DECOR_STORAGE_KEY) !== 'false');
  /** Hats, snow and lights move. Kept per device: it is about how fast this computer is. */
  const decorAnimations = ref(readStorage(DECOR_ANIMATIONS_STORAGE_KEY) !== 'false');
  watch(decorAnimations, setDecorMotion, { immediate: true, flush: 'sync' });
  const animationsNoticeHidden = ref(readStorage(ANIMATIONS_NOTICE_STORAGE_KEY) === 'true');
  /** The card saying that the animations may be slowing the computer down. */
  const animationsNoticeVisible = computed(
    () => newYearSeason.value && decorAnimations.value && !animationsNoticeHidden.value
  );
  /** The festive layer (garland, snow, tree, hat on the mascot) shows: in season and not switched off. */
  const festiveDecor = computed(() => newYearSeason.value && newYearDecor.value);

  function initAppearance(): void {
    dockAutoHide.value = readStorage(DOCK_AUTOHIDE_STORAGE_KEY) === 'true';
    guestDockAutoHide.value = readStorage(GUEST_DOCK_AUTOHIDE_STORAGE_KEY) === 'true';
    newYearSeason.value = isNewYearSeason();
    newYearDecor.value = readStorage(NEW_YEAR_DECOR_STORAGE_KEY) !== 'false';
    decorAnimations.value = readStorage(DECOR_ANIMATIONS_STORAGE_KEY) !== 'false';
    animationsNoticeHidden.value = readStorage(ANIMATIONS_NOTICE_STORAGE_KEY) === 'true';
  }

  function observeNewYearEvent(): () => void {
    let timer: ReturnType<typeof setTimeout> | undefined;

    function refresh(): void {
      clearTimeout(timer);
      const now = seasonNow();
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

  function setDecorAnimations(enabled: boolean): void {
    decorAnimations.value = enabled;
    writeStorage(DECOR_ANIMATIONS_STORAGE_KEY, String(enabled));
  }

  function dismissAnimationsNotice(): void {
    animationsNoticeHidden.value = true;
    writeStorage(ANIMATIONS_NOTICE_STORAGE_KEY, 'true');
  }

  return {
    dockAutoHide,
    guestDockAutoHide,
    newYearSeason,
    newYearEventActive,
    newYearDecor,
    festiveDecor,
    decorAnimations,
    animationsNoticeVisible,
    initAppearance,
    observeNewYearEvent,
    setDockAutoHide,
    setGuestDockAutoHide,
    setNewYearDecor,
    setDecorAnimations,
    dismissAnimationsNotice
  };
});
