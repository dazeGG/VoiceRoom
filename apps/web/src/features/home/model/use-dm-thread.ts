import { useLocalizedText } from '@/shared/i18n/localized-text';
// The DM thread the lobby has open: its paged history anchored at the newest
// message, the read cursor to commit once that message rendered, and the
// resync that converges the newest page after missed events. The lobby decides
// which peer is open; the thread keeps that peer's messages right.

import { nextTick, ref, toRaw, watch } from 'vue';
import { plainSnapshot } from '@/shared/utils/plain-snapshot';
import { fetchThreadPage, markThreadRead, type DirectMessage } from '@/api/dm';
import { ApiError, failureBody } from '@/api/client';
import type { PublicUser } from '@/api/friends';
import { DirectHistoryFailure, type DirectContact } from '@voiceroom/shared/contracts/messages';
import { createAnchoredHistory } from '@/shared/chat/anchored-history';
import { createHistoryCache } from '@/shared/chat/history-cache';
import { createReadReconciliation } from '@/shared/chat/read-reconciliation';
import { createTrailingTask } from '@/shared/utils/trailing-task';
import { useFriendCallStore } from '@/features/friend-call/friend-call.store';
import { isAppVisible, onAppVisibilityChange } from '@/platform/app-visibility';
import { readStorage, writeStorage } from '@/shared/storage';

/** Conversations kept between visits, by peer id. */
const dmHistoryCache = createHistoryCache<DirectMessage>((messages) =>
  messages.map((message) => plainSnapshot(message))
);

/** `isOpen` answers whether the lobby still shows this peer's thread. */
const READ_RESYNC_DELAY_MS = 1000;
const PROFILE_OPEN_KEY = 'voice-room:dm-profile-open';

export function useDmThread(isOpen: (peerId: string) => boolean, onRead: () => void = () => {}) {
  const peer = ref<PublicUser | null>(null);
  const contact = ref<DirectContact | null>(null);
  const messages = ref<DirectMessage[]>([]);
  const loading = ref(false);
  const loadingOlder = ref(false);
  const hasMoreBefore = ref(false);
  const historyError = useLocalizedText();
  const profileOpen = ref(readStorage(PROFILE_OPEN_KEY) === 'true');

  // Read receipts: what has been on screen is reported once it has rendered.
  // Only a mounted conversation has one; a hidden thread reports nothing.
  let readReconciliation: ReturnType<typeof createReadReconciliation> | null = null;

  const history = createAnchoredHistory<DirectMessage>({
    loadPage: async (peerId, request) => {
      const page = await fetchThreadPage(peerId, request);
      return {
        ...page,
        onAccepted: () => {
          if (isOpen(peerId)) applyContact(page.contact);
        }
      };
    },
    compare: (left, right) => left.createdAt - right.createdAt || left.id.localeCompare(right.id),
    reconcile: (known, incoming) =>
      known.call && (!incoming.call || known.call.revision > incoming.call.revision)
        ? { ...incoming, call: known.call }
        : incoming,
    cache: dmHistoryCache,
    onChange: (state) => {
      messages.value = state.messages;
      loading.value = state.loading;
      loadingOlder.value = state.loadingOlder;
      hasMoreBefore.value = state.hasMoreBefore;
      historyError.value = () => state.error;
    }
  });

  function applyContact(next: DirectContact | undefined): void {
    if (!next) return;
    peer.value = next.peer;
    contact.value = next;
  }

  /** Shows `peerId`'s thread, starting from the known profile. */
  async function open(peerId: string, knownPeer: PublicUser | null): Promise<void> {
    peer.value = knownPeer;
    contact.value = null;
    await history.open(peerId);
    if (isOpen(peerId)) noteLatestRendered();
  }

  /** Starts reporting what the conversation on screen shows; the returned function stops it. */
  function attachReader(peerId: string): () => void {
    const reconciliation = createReadReconciliation({
      scope: `dm:${peerId}`,
      commit: async (cursor) => {
        await markThreadRead(peerId, cursor);
        onRead();
      }
    });
    readReconciliation = reconciliation;
    if (!loading.value) noteLatestRendered();
    const calls = useFriendCallStore();
    let openingWatermark = calls.missedForPeer(peerId)?.watermark;
    let awaitingBootstrap = !calls.missedLoaded;
    const visible = ref(isAppVisible());
    const stopVisibility = onAppVisibilityChange((value) => (visible.value = value));
    const stopMissed = watch(
      () =>
        [
          calls.missedForPeer(peerId)?.watermark,
          calls.missedLoaded,
          messages.value,
          loading.value,
          visible.value
        ] as const,
      ([watermark, loaded, rendered, isLoading, isVisible]) => {
        if (awaitingBootstrap && loaded) {
          awaitingBootstrap = false;
          openingWatermark = watermark;
        }
        if (!isOpen(peerId) || isLoading || !isVisible || !watermark) return;
        const knownWhenOpened =
          openingWatermark?.messageId === watermark.messageId && openingWatermark.missedAt === watermark.missedAt;
        const renderedMiss = rendered.some(
          (message) =>
            message.id === watermark.messageId &&
            message.recipientId === calls.userId &&
            message.call?.missedAt === watermark.missedAt
        );
        if (knownWhenOpened || renderedMiss) void calls.acknowledgeMissed(peerId, watermark);
      },
      { immediate: true, flush: 'post' }
    );
    return () => {
      stopMissed();
      stopVisibility();
      reconciliation.dispose();
      if (readReconciliation === reconciliation) readReconciliation = null;
    };
  }

  /** Converges the newest page with the server after events may have been missed. */
  async function resync(peerId: string): Promise<void> {
    const snapshot = history.beginSnapshot();
    try {
      const page = await fetchThreadPage(peerId, { mode: 'latest' });
      if (!isOpen(peerId)) return;
      const messages = snapshot.apply(page.messages, () => applyContact(page.contact));
      if (!messages) return;
      const firstCreatedAt = page.messages[0]?.createdAt;
      history.reconcileLatest(
        messages,
        (message) => firstCreatedAt == null || message.createdAt >= firstCreatedAt,
        snapshot
      );
      noteLatestRendered();
    } catch (error) {
      if (isOpen(peerId) && error instanceof ApiError && error.code === 'thread_forbidden') {
        const reason = failureBody(error, DirectHistoryFailure)?.messageReason;
        snapshot.applyMetadata(() => {
          const currentPeer = peer.value;
          if (!currentPeer) return;
          applyContact({
            peer: currentPeer,
            isFriend: false,
            canMessage: false,
            messageReason: reason && reason !== 'allowed' ? reason : 'blocked',
            canCall: reason !== undefined && reason !== 'blocked' && (contact.value?.canCall ?? false)
          });
        });
      }
      throw error;
    } finally {
      snapshot.dispose();
    }
  }

  function loadOlder(scrollElement: HTMLElement | null): Promise<void> {
    return history.loadOlder(scrollElement);
  }

  /** Adds a message the open thread shows (sent here or arrived live). */
  function append(incoming: DirectMessage): void {
    // A link preview can arrive as an edit before the message itself is
    // delivered; the later, preview-less copy must not wipe it.
    const known = messages.value.find((existing) => existing.id === incoming.id);
    const knownPreview = known ? toRaw(known).linkPreview : undefined;
    // A new message has no reactions yet; an edit keeps those it had. Either way
    // the reaction store has nothing to ask the server about.
    incoming = { ...incoming, reactions: incoming.reactions ?? known?.reactions ?? [] };
    history.upsert(knownPreview && !incoming.linkPreview ? { ...incoming, linkPreview: knownPreview } : incoming);
  }

  function replace(message: DirectMessage): void {
    history.edit(message, true);
  }

  function remove(messageId: string): void {
    history.remove(messageId);
  }

  /** The peer read everything: our sent messages show as read. */
  function markSentRead(isOwnMessage: (message: DirectMessage) => boolean, at: number): void {
    messages.value = messages.value.map((message) =>
      isOwnMessage(message) && message.readAt == null ? { ...message, readAt: at } : message
    );
  }

  /** Reports the newest cursor once the DOM has rendered the messages. */
  function noteLatestRendered(cursor?: string): void {
    const candidate = cursor || messages.value.findLast((message) => message.readCursor)?.readCursor;
    if (!candidate) return;
    const reconciliation = readReconciliation;
    void nextTick().then(() => reconciliation?.advanceAfterRender(candidate));
  }

  /** A live message rendered; without its cursor, the thread resyncs to learn it. */
  async function noteRealtimeRendered(peerId: string, message: DirectMessage): Promise<void> {
    if (message.readCursor) {
      noteLatestRendered(message.readCursor);
      return;
    }
    if (!isOpen(peerId)) return;
    resyncPeerId = peerId;
    readResync.schedule();
  }

  // Asking for the newest message alone gives its cursor, and one cursor marks
  // everything before it read too: once for a whole burst, not a page per message.
  let resyncPeerId = '';
  const readResync = createTrailingTask(READ_RESYNC_DELAY_MS, () => {
    const peerId = resyncPeerId;
    const snapshot = history.beginSnapshot('cursor');
    void fetchThreadPage(peerId, { mode: 'latest', limit: 1 })
      .then((page) => {
        if (!isOpen(peerId)) return;
        const messages = snapshot.apply(page.messages, () => applyContact(page.contact));
        if (!messages) return;
        const firstCreatedAt = page.messages[0]?.createdAt;
        history.reconcileLatest(
          messages,
          (message) => firstCreatedAt == null || message.createdAt >= firstCreatedAt,
          snapshot
        );
        noteLatestRendered();
      })
      .catch(() => {})
      .finally(() => snapshot.dispose());
  });

  function setProfileOpen(open: boolean): void {
    profileOpen.value = open;
    writeStorage(PROFILE_OPEN_KEY, String(open));
  }

  const toggleProfile = (): void => setProfileOpen(!profileOpen.value);
  const closeProfile = (): void => setProfileOpen(false);

  /** Stops loading the thread that was open (another one opens, or the lobby closes). */
  function close(): void {
    readResync.cancel();
    readReconciliation?.dispose();
    readReconciliation = null;
    history.close();
  }

  function forget(peerId: string): void {
    dmHistoryCache.write(peerId, []);
    if (peer.value?.id !== peerId) return;
    peer.value = null;
    contact.value = null;
    messages.value = [];
  }

  return {
    peer,
    contact,
    messages,
    loading,
    loadingOlder,
    hasMoreBefore,
    historyError,
    profileOpen,
    open,
    attachReader,
    resync,
    loadOlder,
    append,
    replace,
    remove,
    markSentRead,
    noteLatestRendered,
    noteRealtimeRendered,
    toggleProfile,
    closeProfile,
    close,
    forget
  };
}
