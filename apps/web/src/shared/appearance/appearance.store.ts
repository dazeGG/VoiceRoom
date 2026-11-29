import { defineStore } from 'pinia';
import { ref } from 'vue';
import { readStorage, writeStorage } from '@/shared/storage';

export const DOCK_AUTOHIDE_STORAGE_KEY = 'voiceroom.dockAutoHide';
export const GUEST_DOCK_AUTOHIDE_STORAGE_KEY = 'voiceroom.guestDockAutoHide';

export const useAppearanceStore = defineStore('appearance', () => {
  const dockAutoHide = ref(false);
  const guestDockAutoHide = ref(false);

  function initAppearance(): void {
    dockAutoHide.value = readStorage(DOCK_AUTOHIDE_STORAGE_KEY) === 'true';
    guestDockAutoHide.value = readStorage(GUEST_DOCK_AUTOHIDE_STORAGE_KEY) === 'true';
  }

  function setDockAutoHide(enabled: boolean): void {
    dockAutoHide.value = enabled;
    writeStorage(DOCK_AUTOHIDE_STORAGE_KEY, String(enabled));
  }

  function setGuestDockAutoHide(enabled: boolean): void {
    guestDockAutoHide.value = enabled;
    writeStorage(GUEST_DOCK_AUTOHIDE_STORAGE_KEY, String(enabled));
  }

  return { dockAutoHide, guestDockAutoHide, initAppearance, setDockAutoHide, setGuestDockAutoHide };
});
