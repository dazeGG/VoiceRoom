const SCROLLING_CLASS = 'scrollbar--scrolling';
const ENGAGED_CLASS = 'scrollbar--engaged';
const IDLE_DELAY_MS = 1000;
const FADE_MS = 150;

// Gecko exposes the native scrollbar's pointer events on the scroll container.
// Overlay scrollbars leave no measurable gutter, so use a thin edge hit area.
function firefoxScrollbarAt(doc: Document, event: PointerEvent): HTMLElement | null {
  const { clientX, clientY, target } = event;
  const view = doc.defaultView;
  const viewport = doc.scrollingElement;
  const scroller = target === doc ? viewport : target;
  if (!view || !(scroller instanceof HTMLElement)) return null;

  const root = scroller === viewport;
  const { clientWidth, clientHeight, scrollWidth, scrollHeight } = scroller;
  if (scrollWidth <= clientWidth && scrollHeight <= clientHeight) return null;
  const style = view.getComputedStyle(scroller);
  if (style.scrollbarWidth === 'none') return null;

  const rect = scroller.getBoundingClientRect();
  const rightBorder = Number.parseFloat(style.borderRightWidth) || 0;
  const bottomBorder = Number.parseFloat(style.borderBottomWidth) || 0;
  const vertical = root || style.overflowY === 'auto' || style.overflowY === 'scroll';
  const horizontal = root || style.overflowX === 'auto' || style.overflowX === 'scroll';
  const right = root ? view.innerWidth : rect.right - rightBorder;
  const bottom = root ? view.innerHeight : rect.bottom - bottomBorder;
  const left = root ? 0 : rect.left + (Number.parseFloat(style.borderLeftWidth) || 0);
  const top = root ? 0 : rect.top + scroller.clientTop;
  if (clientX < left || clientX >= right || clientY < top || clientY >= bottom) return null;

  const thinOverlay = 8;
  const verticalWidth = Math.max(thinOverlay, right - left - clientWidth);
  const horizontalWidth = Math.max(thinOverlay, bottom - top - clientHeight);
  const overVertical =
    !root && style.direction === 'rtl' ? clientX < left + verticalWidth : clientX >= right - verticalWidth;
  const overHorizontal = clientY >= bottom - horizontalWidth;

  return (vertical && scrollHeight > clientHeight && overVertical) ||
    (horizontal && scrollWidth > clientWidth && overHorizontal)
    ? scroller
    : null;
}

function installFirefoxScrollbarInteraction(doc: Document, view: Window): void {
  let engaged: HTMLElement | null = null;
  let dragging = false;

  function engage(next: HTMLElement | null): void {
    if (engaged === next) return;
    engaged?.classList.remove(ENGAGED_CLASS);
    engaged = next;
    engaged?.classList.add(ENGAGED_CLASS);
  }

  function update(event: PointerEvent): void {
    if (event.pointerType === 'touch') return;
    if (event.type === 'pointerup' || event.buttons === 0) dragging = false;
    if (dragging) return;
    const next = firefoxScrollbarAt(doc, event);
    dragging = event.type === 'pointerdown' && event.button === 0 && next !== null;
    engage(next);
  }

  function clear(): void {
    dragging = false;
    engage(null);
  }

  const options = { capture: true, passive: true };
  doc.addEventListener('pointermove', update, options);
  doc.addEventListener('pointerdown', update, options);
  doc.addEventListener('pointerup', update, options);
  doc.addEventListener('pointercancel', clear, options);
  doc.documentElement.addEventListener('pointerleave', () => {
    if (!dragging) engage(null);
  });
  view.addEventListener('blur', clear);
}

export function installScrollbarVisibility(doc: Document): void {
  const timers = new WeakMap<Element, number>();
  const fades = new WeakMap<Element, Animation>();
  const view = doc.defaultView;
  if (!view) return;
  if (view.CSS?.supports('-moz-appearance: none')) installFirefoxScrollbarInteraction(doc, view);

  doc.addEventListener(
    'scroll',
    (event) => {
      const scroller = event.target === doc ? doc.scrollingElement : event.target;
      if (!(scroller instanceof Element)) return;

      view.clearTimeout(timers.get(scroller));
      fades.get(scroller)?.cancel();
      scroller.classList.add(SCROLLING_CLASS);
      timers.set(
        scroller,
        view.setTimeout(() => {
          scroller.classList.remove(SCROLLING_CLASS);
          timers.delete(scroller);
          if (typeof scroller.animate !== 'function' || view.matchMedia('(prefers-reduced-motion: reduce)').matches)
            return;
          fades.set(
            scroller,
            scroller.animate(
              [{ '--vr-scrollbar-thumb': 'var(--vr-accent)' }, { '--vr-scrollbar-thumb': 'transparent' }],
              { duration: FADE_MS, easing: 'ease' }
            )
          );
        }, IDLE_DELAY_MS)
      );
    },
    { capture: true, passive: true }
  );
}
