import { defineStore } from 'pinia';
import { ref, shallowRef } from 'vue';

/**
 * A request to show the «Новогодняя шапка» section of the profile settings. Whatever offers
 * hats (the sidebar card, the profile menu, a hat's hint, the release notes) calls `request`;
 * the lobby opens the settings and the section scrolls itself into view and calls `consume`.
 * The guest try-on (P5) registers itself with `setGuestTryOn`; until then guests get no link.
 */
export const useHatSectionStore = defineStore('hat-section', () => {
  const pending = ref(false);
  const guestTryOn = shallowRef<(() => void) | null>(null);

  function request(): void {
    pending.value = true;
  }

  function consume(): void {
    pending.value = false;
  }

  function setGuestTryOn(handler: (() => void) | null): void {
    guestTryOn.value = handler;
  }

  return { pending, guestTryOn, request, consume, setGuestTryOn };
});
