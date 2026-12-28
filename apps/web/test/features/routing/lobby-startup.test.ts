import { createPinia, setActivePinia } from 'pinia';
import { expect, test, vi } from 'vitest';
import { useSessionStore } from '@/features/auth/session.store';
import { LOBBY_SESSION_HINT, prefetchRememberedLobby, trackLobbySession } from '@/pages/lobby-startup';
import { authUser } from '../../fixtures/users';

test('only a remembered account starts the lobby import before session verification', () => {
  const pinia = createPinia();
  setActivePinia(pinia);
  localStorage.removeItem(LOBBY_SESSION_HINT);
  const load = vi.fn(() => import('@/features/home/LobbyPage.vue'));
  const stop = trackLobbySession();
  prefetchRememberedLobby(load);
  expect(load).not.toHaveBeenCalled();

  const session = useSessionStore();
  session.setUser(authUser({ id: 'ada', login: 'ada' }));
  const nextPinia = createPinia();
  setActivePinia(nextPinia);
  expect(useSessionStore().loaded).toBe(false);
  prefetchRememberedLobby(load);
  expect(load).toHaveBeenCalledOnce();

  session.clearSession();
  expect(localStorage.getItem(LOBBY_SESSION_HINT)).toBeNull();
  prefetchRememberedLobby(load);
  expect(load).toHaveBeenCalledOnce();
  stop();
});
