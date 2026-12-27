// Dozens of rows built in one go hold the screen for hundreds of milliseconds
// on a phone. A screenful is shown at once; the rest joins in small steps, with
// room for input and painting between them. A thread shows its end first, a
// list its start.

import { computed, nextTick, onScopeDispose, ref, watch, type ComputedRef, type Ref } from 'vue';

const FIRST_ROWS = 16;
const STEP_ROWS = 12;
const LIST_STEP_ROWS = 6;

interface GradualLimitOptions {
  length: () => number;
  first: number;
  whole?: () => boolean;
  /** Runs one step; `add` raises the limit. */
  step: (add: () => void) => void;
  size: number;
}

/** How many rows to show now. Infinity once all have been: later changes appear at once. */
function useGradualLimit({ length, first, whole = () => false, step, size }: GradualLimitOptions): Ref<number> {
  const limit = ref(first);
  let timer: ReturnType<typeof setTimeout> | undefined;
  watch(
    [length, limit, whole],
    ([count, shown, all]) => {
      clearTimeout(timer);
      timer = undefined;
      // An emptied list starts over: the next conversation, or a list loading again.
      if (count === 0) limit.value = first;
      else if (all || shown >= count) limit.value = Infinity;
      else timer = setTimeout(() => step(() => (limit.value += size)), 0);
    },
    { immediate: true, flush: 'post' }
  );
  onScopeDispose(() => clearTimeout(timer));
  return limit;
}

/** The first rows of a list. Order changes keep the rows' keys, so their DOM stays. */
export function useGradualList<T>(rows: () => T[], first: number): ComputedRef<T[]> {
  const limit = useGradualLimit({ length: () => rows().length, first, step: (add) => add(), size: LIST_STEP_ROWS });
  return computed(() => (limit.value >= rows().length ? rows() : rows().slice(0, limit.value)));
}

interface GradualRowsOptions<T> {
  rows: () => T[];
  /** Everything at once: the view is about to go to a row that may be far up. */
  whole: () => boolean;
  scroll: { readonly pinned: boolean; readonly element: HTMLElement | null };
}

export function useGradualRows<T>({ rows, whole, scroll }: GradualRowsOptions<T>): ComputedRef<T[]> {
  async function step(add: () => void): Promise<void> {
    const element = scroll.element;
    const fromEnd = element && !scroll.pinned ? element.scrollHeight - element.scrollTop : null;
    add();
    await nextTick();
    // A reader at the newest message is kept there by the thread itself.
    if (element && fromEnd !== null) element.scrollTop = element.scrollHeight - fromEnd;
  }

  const limit = useGradualLimit({
    length: () => rows().length,
    first: FIRST_ROWS,
    whole,
    step: (add) => void step(add),
    size: STEP_ROWS
  });

  return computed(() => {
    const all = rows();
    return whole() || limit.value >= all.length ? all : all.slice(-limit.value);
  });
}
