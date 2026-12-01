const SCROLLING_CLASS = 'scrollbar--scrolling';
const ENGAGED_CLASS = 'scrollbar--engaged';
const IDLE_DELAY_MS = 1000;
const FADE_MS = 150;

function isOverThumb(pointer: number, trackLength: number, scrollRange: number, offset: number, gutter: number) {
  if (scrollRange <= 0 || trackLength <= 0) return false;
  // Gecko sizes the thumb from its page increment, typically 80% of the scrollport.
  const page = trackLength * 0.8;
  const length = Math.min(trackLength, Math.max(gutter, (trackLength * page) / (page + scrollRange)));
  const start = ((trackLength - length) * Math.min(scrollRange, Math.max(0, offset))) / scrollRange;
  return pointer >= start && pointer < start + length;
}

// Gecko exposes the native scrollbar's pointer events on the scroll container.
// Overlay scrollbars leave no measurable gutter, so use a thin edge hit area.
function firefoxScrollbarAt(doc: Document, event: PointerEvent): HTMLElement | null {
  const { clientX, clientY, target } = event;
  const view = doc.defaultView;
  const viewport = doc.scrollingElement;
  const scroller = target === doc ? viewport : target;
  if (!view || !(scroller instanceof HTMLElement)) return null;

  const root = scroller === viewport;
  const { clientWidth, clientHeight, scrollWidth, scrollHeight, scrollLeft, scrollTop } = scroller;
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
  const verticalGutter = right - left - clientWidth;
  const horizontalGutter = bottom - top - clientHeight;
  const verticalWidth = verticalGutter > 0 ? verticalGutter : thinOverlay;
  const horizontalWidth = horizontalGutter > 0 ? horizontalGutter : thinOverlay;
  const rtl = style.direction === 'rtl';
  const verticalOnLeft = !root && rtl;
  const overVertical = verticalOnLeft ? clientX < left + verticalWidth : clientX >= right - verticalWidth;
  const overHorizontal = clientY >= bottom - horizontalWidth;
  const horizontalRange = scrollWidth - clientWidth;
  const horizontalStart = verticalOnLeft ? left + Math.max(0, verticalGutter) : left;

  return (vertical &&
    overVertical &&
    isOverThumb(clientY - top, clientHeight, scrollHeight - clientHeight, scrollTop, verticalWidth)) ||
    (horizontal &&
      overHorizontal &&
      isOverThumb(
        clientX - horizontalStart,
        clientWidth,
        horizontalRange,
        rtl ? horizontalRange + scrollLeft : scrollLeft,
        horizontalWidth
      ))
    ? scroller
    : null;
}

function installFirefoxScrollbarInteraction(doc: Document, view: Window): void {
  let engaged: HTMLElement | null = null;
  let dragging = false;
  let pointer: PointerEvent | null = null;

  function engage(next: HTMLElement | null): void {
    if (engaged === next) return;
    engaged?.classList.remove(ENGAGED_CLASS);
    engaged = next;
    engaged?.classList.add(ENGAGED_CLASS);
  }

  function update(event: PointerEvent): void {
    if (event.pointerType === 'touch') return;
    pointer = event;
    if (event.type === 'pointerup' || event.buttons === 0) dragging = false;
    if (dragging) return;
    const next = firefoxScrollbarAt(doc, event);
    dragging = event.type === 'pointerdown' && event.button === 0 && next !== null;
    engage(next);
  }

  function clear(): void {
    pointer = null;
    dragging = false;
    engage(null);
  }

  const options = { capture: true, passive: true };
  doc.addEventListener('pointermove', update, options);
  doc.addEventListener('pointerdown', update, options);
  doc.addEventListener('pointerup', update, options);
  doc.addEventListener('pointercancel', clear, options);
  doc.addEventListener(
    'scroll',
    (event) => {
      if (
        !dragging &&
        pointer &&
        (pointer.target === event.target || (event.target === doc && pointer.target === doc.scrollingElement))
      ) {
        engage(firefoxScrollbarAt(doc, pointer));
      }
    },
    options
  );
  doc.documentElement.addEventListener('pointerleave', () => {
    if (!dragging) clear();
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
