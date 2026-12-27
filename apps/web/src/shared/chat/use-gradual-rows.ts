// A first page is dozens of messages, and building them all in one go holds
// the screen for hundreds of milliseconds on a phone. The newest ones, a
// screenful and more, are shown at once; the earlier ones join above in small
// steps, with room for input and painting between them.

import { computed, nextTick, onScopeDispose, ref, watch, type ComputedRef } from 'vue';

const FIRST_ROWS = 16;
const STEP_ROWS = 12;

interface GradualRowsOptions<T> {
  rows: () => T[];
  /** Everything at once: the view is about to go to a row that may be far up. */
  whole: () => boolean;
  scroll: { readonly pinned: boolean; readonly element: HTMLElement | null };
}

export function useGradualRows<T>({ rows, whole, scroll }: GradualRowsOptions<T>): ComputedRef<T[]> {
  const limit = ref(FIRST_ROWS);
  let timer: ReturnType<typeof setTimeout> | undefined;

  async function step(): Promise<void> {
    timer = undefined;
    const element = scroll.element;
    const fromEnd = element && !scroll.pinned ? element.scrollHeight - element.scrollTop : null;
    limit.value += STEP_ROWS;
    await nextTick();
    // A reader at the newest message is kept there by the thread itself.
    if (element && fromEnd !== null) element.scrollTop = element.scrollHeight - fromEnd;
  }

  watch(
    [() => rows().length, limit, whole],
    ([length, shown, all]) => {
      clearTimeout(timer);
      timer = undefined;
      // The next conversation starts over; once everything is shown, new rows are few at a time.
      if (length === 0) limit.value = FIRST_ROWS;
      else if (all || shown >= length) limit.value = Infinity;
      else timer = setTimeout(() => void step(), 0);
    },
    { immediate: true, flush: 'post' }
  );
  onScopeDispose(() => clearTimeout(timer));

  return computed(() => {
    const all = rows();
    return whole() || limit.value >= all.length ? all : all.slice(-limit.value);
  });
}
