import { t } from '@/shared/i18n';
import { useLocalizedText, currentErrorMessage } from '@/shared/i18n/localized-text';
import { nextTick, shallowReactive } from 'vue';
import type { HistoryCache } from './history-cache';
import { createHistorySnapshots } from './history-snapshots';
import { keysOf, mergeById } from '@/shared/utils/collections';

export interface AnchoredHistoryPage<T> {
  messages: T[];
  onAccepted?: () => void;
  pageInfo: {
    before?: string | undefined;
    hasMoreBefore: boolean;
  };
}

interface AnchoredHistoryOptions<T extends { id: string }> {
  loadPage: (
    scope: string,
    request: { mode: 'latest' | 'before' | 'around'; cursor?: string; messageId?: string; signal: AbortSignal }
  ) => Promise<AnchoredHistoryPage<T>>;
  compare?: (left: T, right: T) => number;
  reconcile?: (known: T, incoming: T) => T;
  /** Where a scope's newest messages are kept between visits; without it nothing is kept. */
  cache?: HistoryCache<T>;
  onChange?: (state: AnchoredHistoryState<T>) => void;
}

interface AnchoredHistoryState<T> {
  messages: T[];
  loading: boolean;
  loadingOlder: boolean;
  hasMoreBefore: boolean;
  before: string | undefined;
  error: string;
}

export function createAnchoredHistory<T extends { id: string }>(options: AnchoredHistoryOptions<T>) {
  const errorText = useLocalizedText();
  let scope = '';
  let generation = 0;
  let controller: AbortController | null = null;
  let olderPromise: Promise<void> | null = null;
  // The kept copy is shown and the newest page is on its way.
  let revalidating = false;
  const snapshots = createHistorySnapshots<T>(options.reconcile);

  const state: AnchoredHistoryState<T> = shallowReactive({
    messages: [],
    loading: false,
    loadingOlder: false,
    hasMoreBefore: false,
    before: undefined,
    get error() {
      return errorText.value;
    }
  });

  function notify(): void {
    options.onChange?.(state);
  }

  function ordered(items: T[]): T[] {
    return options.compare ? items.sort(options.compare) : items;
  }

  function merge(items: T[]): void {
    state.messages = ordered(mergeById(state.messages, items, options.reconcile));
    notify();
  }

  // What was shown is kept for the next visit, with the edits and messages
  // realtime added while it was open.
  function remember(): void {
    if (!scope || !options.cache || state.loading || revalidating) return;
    options.cache.write(scope, state.messages);
  }

  async function open(nextScope: string, messageId?: string): Promise<void> {
    remember();
    generation += 1;
    snapshots.reset();
    const requestGeneration = generation;
    scope = nextScope;
    controller?.abort();
    controller = new AbortController();
    olderPromise = null;
    // A visit to the newest messages starts from the copy kept last time and
    // swaps in the page once it arrives; a linked message has no such copy.
    const cached = !messageId && options.cache ? options.cache.read(nextScope) : undefined;
    revalidating = Boolean(cached);
    state.messages = cached ? ordered(cached) : [];
    state.loading = !cached;
    state.loadingOlder = false;
    state.before = undefined;
    state.hasMoreBefore = false;
    errorText.value = '';
    notify();
    const snapshot = snapshots.begin('open');
    try {
      const page = await options.loadPage(
        scope,
        messageId
          ? { mode: 'around', messageId, signal: controller.signal }
          : { mode: 'latest', signal: controller.signal }
      );
      if (requestGeneration !== generation || controller.signal.aborted) return;
      const messages = snapshot.apply(page.messages, page.onAccepted);
      if (!messages) return;
      const known = new Map(state.messages.map((item) => [item.id, item]));
      state.messages = ordered(
        messages.map((item) => {
          const prior = known.get(item.id);
          return prior && options.reconcile ? options.reconcile(prior, item) : item;
        })
      );
      state.before = page.pageInfo.before;
      state.hasMoreBefore = page.pageInfo.hasMoreBefore;
      notify();
    } catch (error) {
      if (requestGeneration !== generation || controller.signal.aborted) return;
      errorText.value = () => (error instanceof Error ? currentErrorMessage(error) : t('Не удалось загрузить историю'));
      notify();
    } finally {
      snapshot.dispose();
      if (requestGeneration === generation) {
        revalidating = false;
        state.loading = false;
        notify();
      }
    }
  }

  // Only the scroll position is read and kept, so a scroll box will do.
  function loadOlder(scrollElement: Pick<HTMLElement, 'scrollHeight' | 'scrollTop'> | null): Promise<void> {
    if (olderPromise) return olderPromise;
    // The kept copy has no cursor of its own; older pages wait for the page.
    if (revalidating) return Promise.resolve();
    if (!scope || !state.hasMoreBefore || !state.before) return Promise.resolve();
    const requestScope = scope;
    const requestGeneration = generation;
    const cursor = state.before;
    const requestController = new AbortController();
    controller?.signal.addEventListener('abort', () => requestController.abort(), { once: true });
    state.loadingOlder = true;
    errorText.value = '';
    notify();
    const snapshot = snapshots.begin('older');
    let promise: Promise<void> | null = null;
    promise = (async () => {
      try {
        const page = await options.loadPage(requestScope, { mode: 'before', cursor, signal: requestController.signal });
        if (requestGeneration !== generation || requestScope !== scope || requestController.signal.aborted) return;
        const messages = snapshot.apply(page.messages, page.onAccepted);
        if (!messages) return;
        // Measured now, not when the page was asked for: the reader kept scrolling meanwhile.
        const previousHeight = scrollElement?.scrollHeight ?? 0;
        const previousTop = scrollElement?.scrollTop ?? 0;
        state.loadingOlder = false;
        merge(messages);
        state.before = page.pageInfo.before;
        state.hasMoreBefore = page.pageInfo.hasMoreBefore;
        notify();
        await nextTick();
        if (scrollElement && requestGeneration === generation) {
          scrollElement.scrollTop = previousTop + Math.max(0, scrollElement.scrollHeight - previousHeight);
        }
      } catch (error) {
        if (!requestController.signal.aborted && requestGeneration === generation) {
          errorText.value = () =>
            error instanceof Error ? currentErrorMessage(error) : t('Не удалось загрузить старые сообщения');
          notify();
        }
      } finally {
        snapshot.dispose();
        if (requestGeneration === generation) {
          state.loadingOlder = false;
          notify();
        }
        if (olderPromise === promise) olderPromise = null;
      }
    })();
    olderPromise = promise;
    return olderPromise;
  }

  function upsert(item: T): void {
    snapshots.upsert(item);
    merge([item]);
  }

  /** An edit may arrive before its message; retain it for an in-flight page. */
  function edit(item: T, appendUnknown = false): void {
    if (!snapshots.edit(item, appendUnknown)) return;
    if (appendUnknown || state.messages.some((message) => message.id === item.id)) merge([item]);
  }

  /** Changes what is shown in place, for facts the server told about many messages at once. */
  function patch(change: (item: T) => T): void {
    state.messages = state.messages.map(change);
    notify();
  }

  function remove(id: string): void {
    snapshots.remove(id);
    state.messages = state.messages.filter((item) => item.id !== id);
    notify();
  }

  function reconcileLatest(
    items: T[],
    belongsToLatestWindow: (item: T) => boolean,
    source: Pick<typeof snapshots, 'upsert' | 'remove'> = snapshots
  ): void {
    const incomingIds = keysOf(items, (item) => item.id);
    for (const item of state.messages) {
      if (belongsToLatestWindow(item) && !incomingIds.has(item.id)) source.remove(item.id);
    }
    for (const item of items) source.upsert(item);
    state.messages = state.messages.filter((item) => !belongsToLatestWindow(item) || incomingIds.has(item.id));
    merge(items);
  }

  function close(): void {
    remember();
    generation += 1;
    snapshots.reset();
    scope = '';
    controller?.abort();
    controller = null;
    olderPromise = null;
  }

  return {
    state,
    open,
    loadOlder,
    upsert,
    edit,
    patch,
    remove,
    merge,
    reconcileLatest,
    beginSnapshot: snapshots.begin,
    close
  };
}
