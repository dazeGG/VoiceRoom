import { getCurrentScope, onScopeDispose } from 'vue';

const SLOP = 8;

export interface HorizontalDragOptions {
  /** Whether this press may turn into a drag. */
  accepts(event: PointerEvent): boolean;
  /** Whether a movement in this direction starts the drag (`-1` is left). */
  direction(sign: -1 | 1): boolean;
  move(dx: number): void;
  /** `cancelled` is true when the browser took the pointer away. */
  end(dx: number, cancelled: boolean): void;
}

/**
 * A touch or pen drag along the horizontal axis. A movement that is mostly
 * vertical is left to the browser, so the element needs `touch-action: pan-y`.
 * The click that follows a drag is swallowed by `clickCapture`.
 */
export function useHorizontalDrag(options: HorizontalDragOptions) {
  let start: { x: number; y: number; id: number } | null = null;
  let dragging = false;
  let dragged = false;
  let dx = 0;

  function move(event: PointerEvent): void {
    if (!start || event.pointerId !== start.id) return;
    dx = event.clientX - start.x;
    const dy = event.clientY - start.y;
    if (!dragging) {
      if (Math.abs(dx) <= SLOP && Math.abs(dy) <= SLOP) return;
      if (Math.abs(dy) >= Math.abs(dx) || !options.direction(dx < 0 ? -1 : 1)) {
        stop();
        return;
      }
      dragging = true;
      dragged = true;
    }
    options.move(dx);
  }

  function end(event: PointerEvent): void {
    if (!start || event.pointerId !== start.id) return;
    const was = dragging;
    stop();
    if (was) options.end(dx, event.type === 'pointercancel');
  }

  function stop(): void {
    start = null;
    dragging = false;
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', end);
    window.removeEventListener('pointercancel', end);
  }

  function pointerdown(event: PointerEvent): void {
    dragged = false;
    stop();
    if (event.pointerType === 'mouse' || !event.isPrimary || !options.accepts(event)) return;
    start = { x: event.clientX, y: event.clientY, id: event.pointerId };
    dx = 0;
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
  }

  /** True when the click was the tail of a drag and has been swallowed. */
  function clickCapture(event: MouseEvent): boolean {
    if (!dragged) return false;
    dragged = false;
    event.preventDefault();
    event.stopImmediatePropagation();
    return true;
  }

  if (getCurrentScope()) onScopeDispose(stop);

  return { pointerdown, clickCapture };
}
