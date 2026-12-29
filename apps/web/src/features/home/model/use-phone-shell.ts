// The portrait phone's shell: which tab the lists are on, the search screen, and the unread counts
// of the bottom bar. A conversation or a room opens over the tab and closes back to it.

import type { Router } from 'vue-router';
import { computed, ref, watch } from 'vue';
import { useFriendCallStore } from '@/features/friend-call/friend-call.store';
import { useChatMuted } from './chat-summary';
import type { LobbyStore } from './lobby.store';
import { usePhoneScreenHistory } from './use-phone-history';

export type PhoneTab = 'chats' | 'rooms' | 'friends' | 'me';

export function usePhoneShell(lobby: LobbyStore, router: Router, portrait: () => boolean) {
  const calls = useFriendCallStore();
  const muted = useChatMuted();
  const tab = ref<PhoneTab>('chats');
  const stack = usePhoneScreenHistory(router, portrait, () => {
    tab.value = 'me';
  });
  const searching = ref(false);
  /** The one conversation the search is limited to, opened from its profile. */
  const searchPeer = ref<{ id: string; name: string } | null>(null);
  const unreadChats = computed(
    () =>
      lobby.conversations.filter(
        (chat) =>
          (!muted(chat) && lobby.isConversationUnread(chat.peer.id)) ||
          Boolean(calls.missedForPeer(chat.peer.id)?.count)
      ).length
  );

  // Every way into the people list (a request link, a room's «друзья») is this tab.
  watch(
    () => lobby.view,
    (view) => {
      if (view === 'people') tab.value = 'friends';
    }
  );

  function openSearch(peer: { id: string; name: string } | null = null): void {
    searchPeer.value = peer;
    searching.value = true;
    if (peer) lobby.showHome();
  }

  function selectTab(next: PhoneTab): void {
    tab.value = next;
    if (next === 'friends') lobby.showPeople();
    else lobby.showHome();
  }

  return { ...stack, tab, searching, searchPeer, unreadChats, openSearch, selectTab };
}

export type PhoneShell = ReturnType<typeof usePhoneShell>;
