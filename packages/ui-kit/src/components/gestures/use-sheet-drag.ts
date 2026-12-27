import { nextTick, onScopeDispose, ref, type CSSProperties } from 'vue';
import { motionTime } from '../overlay-motion';

const CLOSE_DISTANCE = 80;

export function useSheetDrag(options: {
  grip: string;
  open: () => boolean;
  disabled: () => boolean;
  close: () => void;
}) {
  const style = ref<CSSProperties>();
  let start: { y: number; id: number; offset: number; duration: number } | null = null;
  let distance = 0;
  let timer: ReturnType<typeof setTimeout>;
  let settling = false;

  function move(event: PointerEvent): void {
    if (!start || event.pointerId !== start.id) return;
    distance = Math.max(0, event.clientY - start.y);
    style.value = { ...style.value, transform: `translateY(${Math.max(0, start.offset + event.clientY - start.y)}px)` };
  }

  function end(event: PointerEvent): void {
    if (!start || event.pointerId !== start.id) return;
    const { duration } = start;
    const closing = event.type === 'pointerup' && distance > CLOSE_DISTANCE && !options.disabled();
    releasePointer();
    style.value = { animation: 'none', transform: closing ? 'translateY(100%)' : undefined };
    if (!closing) return;

    settling = true;
    const finish = () => {
      if (options.open() && !options.disabled()) options.close();
      void nextTick(() => {
        if (options.open() && settling) stop();
      });
    };
    if (duration) timer = setTimeout(finish, duration + 16);
    else finish();
  }

  function releasePointer(): void {
    start = null;
    distance = 0;
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', end);
    window.removeEventListener('pointercancel', end);
  }

  function stop(): void {
    releasePointer();
    clearTimeout(timer);
    settling = false;
    style.value = undefined;
  }

  function pointerdown(event: PointerEvent): void {
    const target = event.target;
    const sheet = event.currentTarget;
    if (!(target instanceof Element) || !(sheet instanceof HTMLElement) || event.button > 0) return;
    if (
      start ||
      settling ||
      !options.open() ||
      options.disabled() ||
      !target.closest(options.grip) ||
      target.closest('button, a, input')
    )
      return;
    // Take over the current position if the entry or snap-back is still moving.
    const transform = getComputedStyle(sheet).transform;
    const offset = transform.startsWith('matrix') ? new DOMMatrixReadOnly(transform).m42 : 0;
    start = { y: event.clientY, id: event.pointerId, offset, duration: motionTime(sheet, 'transition') };
    style.value = { animation: 'none', transition: 'none', transform: `translateY(${offset}px)` };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
  }

  function onOpenChange(open: boolean): void {
    if (open || !settling) stop();
    else clearTimeout(timer);
  }

  onScopeDispose(stop);
  return { style, pointerdown, onOpenChange };
}
