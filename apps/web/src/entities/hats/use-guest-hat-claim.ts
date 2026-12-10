import { watch } from 'vue';
import { state as roomClientState } from '@voiceroom/call/engine/core/room-runtime.store';
import { useSessionStore } from '@/features/auth/session.store';
import { useGuestTryOnStore } from './guest-try-on.store';
import { useMyHatsStore } from './my-hats.store';

/**
 * A guest registered and the room page reloaded signed in: once back in the call, the hat they
 * chose is claimed (so a party of three can count) and forgotten. The server picks what is worn.
 */
export function useGuestHatClaim(): void {
  const session = useSessionStore();
  const tryOn = useGuestTryOnStore();
  const myHats = useMyHatsStore();
  watch(
    [() => session.user?.id ?? null, () => roomClientState.joined],
    ([userId, joined]) => {
      if (!userId || !joined || !tryOn.pending) return;
      const hat = tryOn.takePending();
      if (hat) void myHats.claim(hat);
    },
    { immediate: true }
  );
}
