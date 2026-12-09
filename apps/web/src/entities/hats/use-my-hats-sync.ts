import { watch } from 'vue';
import { syncLocalHat } from '@voiceroom/call/engine';
import { useSessionStore } from '@/features/auth/session.store';
import { useMyHatsStore } from './my-hats.store';

/** Keeps my hats loaded while signed in, and my own call tile in step with them. */
export function useMyHatsSync(): void {
  const session = useSessionStore();
  const myHats = useMyHatsStore();
  watch(
    () => session.user?.id ?? null,
    (userId) => {
      if (userId) myHats.start();
      else myHats.stop();
    },
    { immediate: true }
  );
  watch(
    () => myHats.shownHat,
    (hat) => syncLocalHat(hat),
    { immediate: true }
  );
}
