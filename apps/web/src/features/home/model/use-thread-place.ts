// Where the reader of a phone thread is: at the newest message or away from it
// (then a button leads back and counts what arrived meanwhile), and keeping the
// same lines above the keyboard when it opens or closes.

import { ref, watch, type Ref } from 'vue';

/** Farther than this from the end, the way back to the newest message is offered. */
const AWAY_PX = 160;

export function useThreadPlace(
  element: Ref<HTMLElement | null>,
  /** Whether the reader is away from the end, where staying put is this module's work. */
  scrolledBack: () => boolean,
  keepsAboveKeyboard: () => boolean
) {
  const away = ref(false);
  const arrived = ref(0);

  function onScroll(): void {
    const scroller = element.value;
    if (!scroller) return;
    away.value = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight > AWAY_PX;
    if (!away.value) arrived.value = 0;
  }

  watch(
    () => (keepsAboveKeyboard() ? element.value : null),
    (scroller, _previous, onCleanup) => {
      if (!scroller || typeof ResizeObserver === 'undefined') return;
      let height = scroller.clientHeight;
      const observer = new ResizeObserver(() => {
        const next = scroller.clientHeight;
        // The distance to the end stays what it was. At the end the thread's own
        // scrolling keeps it there, and the browser clamps what grows.
        if (next !== height && scrolledBack()) scroller.scrollTop += height - next;
        height = next;
      });
      observer.observe(scroller);
      onCleanup(() => observer.disconnect());
    },
    { flush: 'post' }
  );

  return { away, arrived, onScroll };
}
