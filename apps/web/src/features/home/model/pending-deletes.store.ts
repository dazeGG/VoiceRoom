// Own messages deleted on a phone without a question. A message leaves the
// thread at once, and «Вернуть» brings it back while the server has not been
// asked: the request goes out after five seconds, or at once when the
// conversation closes, the page is hidden or the session is about to end.

import { defineStore } from 'pinia';
import { shallowReactive } from 'vue';
import { deleteDirectMessage } from '@/api/dm';
import { useSessionStore } from '@/features/auth/session.store';
import { t } from '@/shared/i18n';
import { useLobbyStore } from './lobby.store';
import { useToastsStore } from './toasts.store';

export const UNDO_MS = 5000;

interface PendingDelete {
  peerId: string;
  messageId: string;
  toastId: string;
  timer: ReturnType<typeof setTimeout>;
  onDeleted: () => void;
}

export const usePendingDeletesStore = defineStore('pending-dm-deletes', () => {
  const lobby = useLobbyStore();
  const toasts = useToastsStore();
  const session = useSessionStore();
  /** Messages the thread does not show: waiting, or being deleted. */
  const hidden = shallowReactive(new Set<string>());
  const waiting = new Map<string, PendingDelete>();

  function take(messageId: string): PendingDelete | undefined {
    const entry = waiting.get(messageId);
    if (!entry) return undefined;
    waiting.delete(messageId);
    clearTimeout(entry.timer);
    toasts.dismissToast(entry.toastId);
    if (!waiting.size) listen(false);
    return entry;
  }

  async function commit(messageId: string): Promise<void> {
    const entry = take(messageId);
    if (!entry) return;
    try {
      await deleteDirectMessage(entry.peerId, messageId);
      if (lobby.selectedFriendId === entry.peerId) lobby.thread.remove(messageId);
      entry.onDeleted();
      void lobby.refreshFriends().catch(() => {});
    } catch (cause) {
      toasts.pushToast(cause instanceof Error && cause.message ? cause.message : t('Не удалось удалить сообщение'), {
        variant: 'error'
      });
    } finally {
      hidden.delete(messageId);
    }
  }

  /** Sends what is waiting now: all of it, or what belongs to one conversation. */
  function flush(peerId?: string): void {
    for (const entry of [...waiting.values()]) {
      if (peerId === undefined || entry.peerId === peerId) void commit(entry.messageId);
    }
  }

  function undo(messageId: string): void {
    if (take(messageId)) hidden.delete(messageId);
  }

  const onPageHide = (): void => flush();
  const onVisibility = (): void => {
    if (document.visibilityState === 'hidden') flush();
  };
  function listen(on: boolean): void {
    const change = on ? 'addEventListener' : 'removeEventListener';
    window[change]('pagehide', onPageHide);
    document[change]('visibilitychange', onVisibility);
  }

  // Signing out announces the end of the session before it asks for it, while
  // the request can still be made.
  session.$onAction(({ name }) => {
    if (name === 'expectSessionEnd') flush();
  });

  function schedule(peerId: string, messageId: string, onDeleted: () => void = () => {}): void {
    if (hidden.has(messageId)) return;
    if (!waiting.size) listen(true);
    hidden.add(messageId);
    const toastId = toasts.pushToast(t('Сообщение удалено'), {
      duration: UNDO_MS,
      actions: [{ label: t('Вернуть'), onClick: () => undo(messageId) }]
    });
    waiting.set(messageId, {
      peerId,
      messageId,
      toastId,
      onDeleted,
      timer: setTimeout(() => void commit(messageId), UNDO_MS)
    });
  }

  return { hidden, schedule, undo, flush };
});
