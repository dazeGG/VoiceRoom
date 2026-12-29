import { getCurrentScope, onScopeDispose } from 'vue';

const SLOP = 8;
const DOUBLE_TAP_MS = 300;
const DOUBLE_TAP_SLOP = 24;
const CLICK_WAIT_MS = 700;
const INTERACTIVE =
  'a[href], button, input, textarea, select, audio, video, [role="button"], [role="link"], [contenteditable="true"]';

export interface PressOptions {
  onLongPress(event: PointerEvent): void;
  onDoubleTap?(event: PointerEvent): void;
  delay?: number;
  disabled?: () => boolean;
}

export interface PressHandlers {
  onPointerdown(event: PointerEvent): void;
  onPointermove(event: PointerEvent): void;
  onPointerup(event: PointerEvent): void;
  onPointercancel(event: PointerEvent): void;
  onContextmenu(event: MouseEvent): void;
}

/** Long press and double tap for touch and pen. Spread the result with `v-bind`. */
export function usePress(options: PressOptions): PressHandlers {
  let pending: { event: PointerEvent; x: number; y: number; timer: ReturnType<typeof setTimeout> } | null = null;
  let lastTap: { time: number; x: number; y: number; element: EventTarget | null } | null = null;
  let disarm: (() => void) | null = null;

  function cancel(): void {
    if (!pending) return;
    clearTimeout(pending.timer);
    pending = null;
    window.removeEventListener('scroll', cancel, true);
    window.removeEventListener('pointercancel', cancel);
  }

  // The finger is still down: the click and the native context menu that may
  // follow belong to this press. Each is swallowed once, wherever it lands.
  function suppressFollowing(pointerId: number): void {
    disarm?.();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const swallow = (event: Event): void => {
      event.preventDefault();
      event.stopImmediatePropagation();
      window.removeEventListener(event.type, swallow, true);
    };
    const release = (event: PointerEvent): void => {
      if (event.pointerId === pointerId) timer = setTimeout(remove, CLICK_WAIT_MS);
    };
    function remove(): void {
      clearTimeout(timer);
      window.removeEventListener('click', swallow, true);
      window.removeEventListener('contextmenu', swallow, true);
      window.removeEventListener('pointerup', release, true);
      window.removeEventListener('pointerdown', remove, true);
      window.removeEventListener('keydown', remove, true);
      disarm = null;
    }
    window.addEventListener('click', swallow, true);
    window.addEventListener('contextmenu', swallow, true);
    window.addEventListener('pointerup', release, true);
    window.addEventListener('pointerdown', remove, true);
    window.addEventListener('keydown', remove, true);
    disarm = remove;
  }

  function fire(): void {
    if (!pending) return;
    const { event } = pending;
    cancel();
    lastTap = null;
    suppressFollowing(event.pointerId);
    navigator.vibrate?.(10);
    options.onLongPress(event);
  }

  function onPointerdown(event: PointerEvent): void {
    cancel();
    if (event.pointerType !== 'touch' && event.pointerType !== 'pen') return;
    if (!event.isPrimary || options.disabled?.()) return;
    pending = { event, x: event.clientX, y: event.clientY, timer: setTimeout(fire, options.delay ?? 450) };
    window.addEventListener('scroll', cancel, true);
    window.addEventListener('pointercancel', cancel);
  }

  function onPointermove(event: PointerEvent): void {
    if (pending && Math.hypot(event.clientX - pending.x, event.clientY - pending.y) > SLOP) {
      cancel();
      lastTap = null;
    }
  }

  function onPointerup(event: PointerEvent): void {
    if (!pending || event.pointerId !== pending.event.pointerId) return;
    cancel();
    if (!options.onDoubleTap) return;
    const element = event.currentTarget;
    const control = event.target instanceof Element ? event.target.closest(INTERACTIVE) : null;
    if (control && control !== element && element instanceof Element && element.contains(control)) {
      lastTap = null;
      return;
    }
    const tap = { time: Date.now(), x: event.clientX, y: event.clientY, element };
    if (
      lastTap &&
      lastTap.element === element &&
      tap.time - lastTap.time <= DOUBLE_TAP_MS &&
      Math.hypot(tap.x - lastTap.x, tap.y - lastTap.y) <= DOUBLE_TAP_SLOP
    ) {
      lastTap = null;
      options.onDoubleTap(event);
      return;
    }
    lastTap = tap;
  }

  // Android can report its own long press before ours: take it as the long press.
  function onContextmenu(event: MouseEvent): void {
    if (!pending) return;
    event.preventDefault();
    event.stopPropagation();
    fire();
  }

  if (getCurrentScope()) {
    onScopeDispose(() => {
      cancel();
      disarm?.();
    });
  }

  return { onPointerdown, onPointermove, onPointerup, onPointercancel: cancel, onContextmenu };
}
