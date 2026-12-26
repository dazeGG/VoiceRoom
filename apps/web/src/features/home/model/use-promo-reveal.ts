import { onBeforeUnmount, onMounted, ref } from 'vue';
import { readStorage, writeStorage } from '@/shared/storage';

export function usePromoReveal(userId: string | null, triggerId: string) {
  const key = userId ? 'voiceroom.promoEntry.' + userId : null;
  const promoRevealed = ref(key !== null && readStorage(key) === '1');
  let presses = 0;
  let firstPress = 0;

  function resetOnOtherClick(event: MouseEvent): void {
    if (!event.composedPath().some((target) => target instanceof Element && target.id === triggerId)) presses = 0;
  }

  function revealPress(): void {
    if (!key || promoRevealed.value) return;
    const now = performance.now();
    if (presses === 0 || now - firstPress > 3000) {
      firstPress = now;
      presses = 0;
    }
    presses += 1;
    if (presses !== 10) return;
    promoRevealed.value = true;
    writeStorage(key, '1');
    window.removeEventListener('click', resetOnOtherClick, true);
  }

  onMounted(() => {
    if (key && !promoRevealed.value) window.addEventListener('click', resetOnOtherClick, true);
  });
  onBeforeUnmount(() => window.removeEventListener('click', resetOnOtherClick, true));

  return { promoRevealed, revealPress };
}
