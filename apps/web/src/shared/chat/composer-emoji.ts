// What the desktop emoji popover and the phone emoji panel do alike: the
// frequent list, and telling the other side someone is choosing.

import { onBeforeUnmount, ref, watch } from 'vue';
import { DEFAULT_FREQUENT_REACTIONS, loadFrequentReactions, recordFrequentReaction } from './frequent-reactions';
import { TYPING_NOTICE_INTERVAL_MS } from './typing';

// Shares the frequent list with reactions: the same few emoji tend to be the
// ones someone both reacts with and writes.
const PERSISTENCE_NAMESPACE = 'chat';

/** `userId` is empty for a guest, whose list is the default and is not kept. */
export function useFrequentEmoji(userId: () => string) {
  const frequentEmoji = ref<string[]>([...DEFAULT_FREQUENT_REACTIONS]);

  watch(
    userId,
    (activeUserId, _previous, onCleanup) => {
      let cancelled = false;
      onCleanup(() => {
        cancelled = true;
      });
      void loadFrequentReactions(PERSISTENCE_NAMESPACE, activeUserId).then((emoji) => {
        if (!cancelled && userId() === activeUserId) frequentEmoji.value = emoji;
      });
    },
    { immediate: true }
  );

  function record(emoji: string): void {
    const activeUserId = userId();
    if (!activeUserId) return;
    void recordFrequentReaction(PERSISTENCE_NAMESPACE, activeUserId, emoji).then((ranked) => {
      frequentEmoji.value = ranked;
    });
  }

  return { frequentEmoji, record };
}

// Browsing is repeated at half the notice interval so the host's notifier,
// which throttles to the full interval, never skips a beat and lets the
// "выбирает эмодзи" state lapse while the picker is still open.
export function useEmojiBrowsing(open: () => boolean, browse: () => void): void {
  let timer: ReturnType<typeof setInterval> | undefined;

  function stop(): void {
    clearInterval(timer);
    timer = undefined;
  }

  watch(
    open,
    (isOpen) => {
      stop();
      if (!isOpen) return;
      browse();
      timer = setInterval(browse, TYPING_NOTICE_INTERVAL_MS / 2);
    },
    { immediate: true }
  );

  onBeforeUnmount(stop);
}
