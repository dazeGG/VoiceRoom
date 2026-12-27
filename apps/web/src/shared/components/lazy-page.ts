// A page that is a chunk of its own. While the chunk downloads it shows the
// loading card instead of nothing; a failed download is retried, and after the
// last retry the page offers a reload instead of staying blank.

import { defineAsyncComponent, shallowRef, watch, type Component } from 'vue';
import PageLoadFailed from './PageLoadFailed.vue';
import PageLoading from './PageLoading.vue';

export const PAGE_LOAD_RETRIES = 2;
export const PAGE_LOAD_RETRY_DELAY_MS = 600;

export function lazyPage<T extends Component>(loader: () => Promise<{ default: T }>): T {
  return defineAsyncComponent({
    loader: () => loader().then(({ default: page }) => page),
    loadingComponent: PageLoading,
    delay: 0,
    errorComponent: PageLoadFailed,
    onError(_error, retry, fail, attempts) {
      if (attempts <= PAGE_LOAD_RETRIES) window.setTimeout(retry, PAGE_LOAD_RETRY_DELAY_MS * attempts);
      else fail();
    }
  });
}

// Keep the route's existing waiting card mounted until the page can render.
export function usePageChunk<T extends Component>(enabled: () => boolean, load: () => Promise<{ default: T }>) {
  const component = shallowRef<T>();
  const failed = shallowRef(false);

  watch(
    enabled,
    (shouldLoad, _previous, onCleanup) => {
      if (!shouldLoad || component.value) return;
      let active = true;
      let timer: number | undefined;
      onCleanup(() => {
        active = false;
        window.clearTimeout(timer);
      });
      failed.value = false;

      async function loadPage(attempt: number): Promise<void> {
        try {
          const page = await load();
          if (active) component.value = page.default;
        } catch {
          if (!active) return;
          if (attempt === PAGE_LOAD_RETRIES) failed.value = true;
          else timer = window.setTimeout(() => void loadPage(attempt + 1), PAGE_LOAD_RETRY_DELAY_MS * (attempt + 1));
        }
      }

      void loadPage(0);
    },
    { immediate: true }
  );

  return { component, failed };
}
