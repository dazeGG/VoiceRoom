import { defineStore } from 'pinia';
import { computed, ref } from 'vue';
import { readStorage, writeStorage } from '@/shared/storage';
import { isNewYearSeason } from '@/shared/season/new-year';

export const DOCK_AUTOHIDE_STORAGE_KEY = 'voiceroom.dockAutoHide';
export const GUEST_DOCK_AUTOHIDE_STORAGE_KEY = 'voiceroom.guestDockAutoHide';
export const NEW_YEAR_DECOR_STORAGE_KEY = 'voiceroom.newYearDecor';
export const NEW_YEAR_SOUNDS_STORAGE_KEY = 'voiceroom.newYearSounds';

// The New Year switches are on until someone turns them off.
const readOn = (key: string): boolean => readStorage(key) !== 'false';

export const useAppearanceStore = defineStore('appearance', () => {
  const dockAutoHide = ref(false);
  const guestDockAutoHide = ref(false);
  // Read at creation, not only in initAppearance: the first paint must already honour a saved "off".
  const newYearSeason = ref(isNewYearSeason());
  const newYearDecor = ref(readOn(NEW_YEAR_DECOR_STORAGE_KEY));
  const newYearSounds = ref(readOn(NEW_YEAR_SOUNDS_STORAGE_KEY));
  /** The festive layer (garland, snow, tree, hat on the mascot) shows: in season and not switched off. */
  const festiveDecor = computed(() => newYearSeason.value && newYearDecor.value);
  /** The festive sound set plays: in season and not switched off. Consumed by the sound engine. */
  const festiveSounds = computed(() => newYearSeason.value && newYearSounds.value);

  function initAppearance(): void {
    dockAutoHide.value = readStorage(DOCK_AUTOHIDE_STORAGE_KEY) === 'true';
    guestDockAutoHide.value = readStorage(GUEST_DOCK_AUTOHIDE_STORAGE_KEY) === 'true';
    newYearSeason.value = isNewYearSeason();
    newYearDecor.value = readOn(NEW_YEAR_DECOR_STORAGE_KEY);
    newYearSounds.value = readOn(NEW_YEAR_SOUNDS_STORAGE_KEY);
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

  function setNewYearSounds(enabled: boolean): void {
    newYearSounds.value = enabled;
    writeStorage(NEW_YEAR_SOUNDS_STORAGE_KEY, String(enabled));
  }

  return {
    dockAutoHide,
    guestDockAutoHide,
    newYearSeason,
    newYearDecor,
    newYearSounds,
    festiveDecor,
    festiveSounds,
    initAppearance,
    setDockAutoHide,
    setGuestDockAutoHide,
    setNewYearDecor,
    setNewYearSounds
  };
});
