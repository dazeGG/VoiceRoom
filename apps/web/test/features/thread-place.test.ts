// A phone thread read above its end keeps the same lines over the keyboard as it
// opens and closes.

import { effectScope, nextTick, ref } from 'vue';
import { expect, test, vi } from 'vitest';
import { useThreadPlace } from '@/features/home/model/use-thread-place';

const CONTENT = 2000;

/** A scroll box as a browser keeps it: the position never exceeds what the height leaves. */
function scrollBox(height: number) {
  const element = document.createElement('div');
  let clientHeight = height;
  let scrollTop = 0;
  const clamp = (value: number): number => Math.max(0, Math.min(value, CONTENT - clientHeight));
  Object.defineProperties(element, {
    scrollHeight: { get: () => CONTENT },
    clientHeight: { get: () => clientHeight },
    scrollTop: {
      get: () => scrollTop,
      set: (value: number) => {
        scrollTop = clamp(value);
      }
    }
  });
  let resized = (): void => {};
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(callback: () => void) {
        resized = callback;
      }
      observe(): void {}
      disconnect(): void {}
    }
  );
  /** Layout clamps first, then observers hear of the new height. */
  const resize = (next: number): void => {
    clientHeight = next;
    scrollTop = clamp(scrollTop);
    resized();
  };
  return { element, resize, fromEnd: () => CONTENT - scrollTop - clientHeight };
}

async function reading(fromEnd: number) {
  const box = scrollBox(600);
  const scope = effectScope();
  const element = ref<HTMLElement | null>(null);
  const place = scope.run(() =>
    useThreadPlace(
      element,
      () => true,
      () => true
    )
  );
  if (!place) throw new Error('the thread place was not created');
  // The box appears once the thread has mounted.
  element.value = box.element;
  await nextTick();
  // The keyboard is up, and the reader is a little above the end.
  box.resize(300);
  box.element.scrollTop = CONTENT - 300 - fromEnd;
  place.onScroll();
  return { ...box, place, stop: () => scope.stop() };
}

for (const fromEnd of [100, 500]) {
  test(`closing the keyboard keeps a reader ${fromEnd} px above the end where they were`, async () => {
    const { resize, place, fromEnd: distance, stop } = await reading(fromEnd);
    resize(600);
    // The browser reports the clamp as a scroll.
    place.onScroll();
    expect(distance()).toBe(fromEnd);
    resize(300);
    expect(distance()).toBe(fromEnd);
    stop();
  });
}
