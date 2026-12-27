import { watch } from 'vue';
import { readStorage, removeStorage, writeStorage } from '@voiceroom/ui/storage';
import { useSessionStore } from '@/features/auth/session.store';

export const LOBBY_SESSION_HINT = 'voiceroom.lobby-session';

export function trackLobbySession(): () => void {
  const session = useSessionStore();
  return watch(
    [() => session.loaded, () => session.loadError, () => Boolean(session.user)],
    ([loaded, failed, signedIn]) => {
      if (!loaded || failed) return;
      if (signedIn) writeStorage(LOBBY_SESSION_HINT, '1');
      else removeStorage(LOBBY_SESSION_HINT);
    },
    { flush: 'sync' }
  );
}

export function prefetchRememberedLobby(load = () => import('@/features/home/LobbyPage.vue')): void {
  const session = useSessionStore();
  const signedIn =
    session.loaded && !session.loadError ? Boolean(session.user) : readStorage(LOBBY_SESSION_HINT) === '1';
  if (signedIn) void load().catch(() => {});
}
