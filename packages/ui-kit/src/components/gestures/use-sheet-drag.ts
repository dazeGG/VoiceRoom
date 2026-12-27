import { ref, type CSSProperties } from 'vue';

const CLOSE_DISTANCE = 80;

/**
 * Drag a bottom sheet down by its handle or header: past 80px it closes,
 * otherwise it snaps back. `pointerdown` goes on the sheet itself.
 */
export function useSheetDrag(options: { grip: string; disabled: () => boolean; close: () => void }) {
  const style = ref<CSSProperties>();
  let start: { y: number; id: number } | null = null;
  let distance = 0;

  function move(event: PointerEvent): void {
    if (!start || event.pointerId !== start.id) return;
    distance = Math.max(0, event.clientY - start.y);
    style.value = { transform: `translateY(${distance}px)`, transition: 'none' };
  }

  function end(event: PointerEvent): void {
    if (!start || event.pointerId !== start.id) return;
    const closing = event.type === 'pointerup' && distance > CLOSE_DISTANCE && !options.disabled();
    stop();
    if (closing) options.close();
  }

  function stop(): void {
    start = null;
    distance = 0;
    style.value = undefined;
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', end);
    window.removeEventListener('pointercancel', end);
  }

  function pointerdown(event: PointerEvent): void {
    const target = event.target;
    if (!(target instanceof Element) || event.button > 0 || options.disabled()) return;
    if (!target.closest(options.grip) || target.closest('button, a, input')) return;
    stop();
    start = { y: event.clientY, id: event.pointerId };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
  }

  return { style, pointerdown, stop };
}
