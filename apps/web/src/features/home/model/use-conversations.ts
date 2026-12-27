import { ref, toRaw } from 'vue';
import { fetchConversations } from '@/api/dm';
import type { ConversationSummary } from '@voiceroom/shared/contracts/messages';

export function useConversations() {
  const entries = ref<ConversationSummary[]>([]);
  const loaded = ref(false);
  const failed = ref(false);
  let session: AbortController | null = null;
  let refreshing = false;
  let invalidated = false;

  // A row whose summary did not change keeps its object, so it is not rendered again.
  function keepUnchanged(next: ConversationSummary[]): ConversationSummary[] {
    const known = new Map(toRaw(entries.value).map((entry) => [entry.peer.id, toRaw(entry)]));
    return next.map((entry) => {
      const before = known.get(entry.peer.id);
      return before && JSON.stringify(before) === JSON.stringify(entry) ? before : entry;
    });
  }

  /**
   * Shows a live text message in the list at once. The refresh that follows it
   * confirms the row, but waits for a pause while messages keep coming.
   */
  function noteMessage(
    peerId: string,
    message: { preview: string; at: number; fromMe: boolean; unread: boolean }
  ): void {
    const known = entries.value.find(({ peer }) => peer.id === peerId);
    if (!known || known.lastMessage.at > message.at) return;
    const { preview, at, fromMe, unread } = message;
    const updated: ConversationSummary = {
      ...known,
      lastMessage: { preview, kind: 'text', at, fromMe },
      unreadCount: known.unreadCount + (unread ? 1 : 0)
    };
    entries.value = [updated, ...entries.value.filter((entry) => entry !== known)];
  }

  async function refresh(): Promise<void> {
    const signal = session?.signal;
    if (!signal) return;
    invalidated = true;
    if (refreshing) return;
    refreshing = true;
    // Events can arrive during a GET. Coalesce them into a fresh snapshot so a
    // stale list cannot resurrect a removed friend or put an older chat first.
    while (invalidated && !signal.aborted) {
      invalidated = false;
      try {
        const result = await fetchConversations(signal);
        if (!signal.aborted && !invalidated) {
          entries.value = keepUnchanged(result);
          loaded.value = true;
          failed.value = false;
        }
      } catch {
        if (!signal.aborted && !invalidated) failed.value = true;
      }
    }
    if (!signal.aborted) refreshing = false;
  }

  function stop(): void {
    session?.abort();
    session = null;
    refreshing = false;
    invalidated = false;
    entries.value = [];
    loaded.value = false;
    failed.value = false;
  }

  function start(): void {
    stop();
    session = new AbortController();
    void refresh();
  }

  function remove(peerId: string): void {
    entries.value = entries.value.filter(({ peer }) => peer.id !== peerId);
    void refresh();
  }

  return { entries, loaded, failed, start, stop, refresh, remove, noteMessage };
}
