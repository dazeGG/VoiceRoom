// Search inside direct messages: debounced, only the latest query answers, paged.

import { onScopeDispose, ref, watch } from 'vue';
import type { DirectSearchItem } from '@voiceroom/shared/contracts/messages';
import { searchDirectMessages } from '@/api/dm';

export const MIN_MESSAGE_QUERY = 2;
const MAX_MESSAGE_QUERY = 100;
const DEBOUNCE_MS = 250;

export function useMessageSearch(query: () => string, peerId: () => string | undefined = () => undefined) {
  const items = ref<DirectSearchItem[]>([]);
  const nextCursor = ref<string | null>(null);
  const loading = ref(false);
  const failed = ref(false);
  let controller: AbortController | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function cancel(): void {
    clearTimeout(timer);
    controller?.abort();
    controller = null;
  }

  async function load(value: string, cursor?: string): Promise<void> {
    const request = new AbortController();
    controller = request;
    loading.value = true;
    failed.value = false;
    try {
      const page = await searchDirectMessages(value, { cursor, peerId: peerId(), signal: request.signal });
      if (request.signal.aborted) return;
      items.value = cursor ? [...items.value, ...page.items] : page.items;
      nextCursor.value = page.nextCursor;
    } catch {
      if (!request.signal.aborted) failed.value = true;
    } finally {
      if (!request.signal.aborted) loading.value = false;
    }
  }

  const term = (): string => query().trim().slice(0, MAX_MESSAGE_QUERY);

  watch(
    term,
    (value) => {
      cancel();
      items.value = [];
      nextCursor.value = null;
      failed.value = false;
      loading.value = value.length >= MIN_MESSAGE_QUERY;
      if (value.length >= MIN_MESSAGE_QUERY) timer = setTimeout(() => void load(value), DEBOUNCE_MS);
    },
    { immediate: true }
  );
  onScopeDispose(cancel);

  /** The next page, or the failed request again. */
  function more(): void {
    if (loading.value) return;
    void load(term(), nextCursor.value ?? undefined);
  }

  return { items, nextCursor, loading, failed, more };
}
