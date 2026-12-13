import { watch } from 'vue';
import { syncLocalHat } from '@voiceroom/call/engine';
import { useSessionStore } from '@/features/auth/session.store';
import { useAppearanceStore } from '@/shared/appearance/appearance.store';
import { useMyHatsStore } from './my-hats.store';

/** Keeps my hats loaded while signed in, and my own call tile in step with them. */
export function useMyHatsSync(): void {
  const session = useSessionStore();
  const myHats = useMyHatsStore();
  const appearance = useAppearanceStore();
  watch(
    () => session.user?.id ?? null,
    (userId) => {
      if (userId) myHats.start();
      else myHats.stop();
    },
    { immediate: true }
  );
  watch(
    () => appearance.newYearEventActive,
    () => {
      if (session.user) void myHats.refresh();
    }
  );
  watch(
    () => myHats.shownHat,
    (hat) => syncLocalHat(hat),
    { immediate: true }
  );
}
