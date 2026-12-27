import {
  computed,
  getCurrentInstance,
  inject,
  onScopeDispose,
  ref,
  watch,
  type ComponentInternalInstance,
  type InjectionKey,
  type Ref
} from 'vue';

export interface OverlayPresenceContext {
  /** True while an `OverlayPresence` above is animating its content out. */
  closing: Readonly<Ref<boolean>>;
  /** Reports how long an overlay needs to leave; returns the unregister function. */
  register(exitTime: () => number): () => void;
}

export const overlayPresenceKey: InjectionKey<OverlayPresenceContext> = Symbol('overlay-presence');

/** Overlays that close and freeze their own content, also inside a frozen window. */
export const overlayInstances = new WeakSet<ComponentInternalInstance>();

// An overlay is open while its caller says so and no presence above is removing it.
export function useOverlayOpen(open: () => boolean, exitTime: () => number) {
  const instance = getCurrentInstance();
  if (instance) overlayInstances.add(instance);
  const presence = inject(overlayPresenceKey, null);
  if (presence) onScopeDispose(presence.register(exitTime));
  return computed(() => open() && !presence?.closing.value);
}

export function motionTime(element: HTMLElement | null, kind: 'animation' | 'transition'): number {
  if (!element || document.hidden || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return 0;
  const style = getComputedStyle(element);
  if (kind === 'animation' && (!style.animationName || style.animationName === 'none')) return 0;
  const durations = kind === 'animation' ? style.animationDuration : style.transitionDuration;
  return Math.max(
    0,
    ...durations.split(',').map((part) => {
      const value = part.trim();
      return (parseFloat(value) || 0) * (value.endsWith('ms') ? 1 : 1000);
    })
  );
}

export function useExitSnapshot<T>(open: () => boolean, read: () => T) {
  return computed<T>((previous) => (open() || previous === undefined ? read() : previous));
}

export function useVisualExit(open: () => boolean, duration: () => number) {
  const leaving = ref(false);
  let timer: ReturnType<typeof setTimeout>;
  const cancel = () => clearTimeout(timer);
  watch(open, (isOpen) => {
    cancel();
    const delay = isOpen ? 0 : duration();
    leaving.value = delay > 0;
    if (delay) timer = setTimeout(() => (leaving.value = false), delay + 16);
  });
  onScopeDispose(cancel);
  return leaving;
}

export function useDialogExit(open: () => boolean, overlay: () => HTMLElement | null) {
  let animatedClose = false;
  const leaving = useVisualExit(open, () => {
    const duration = motionTime(overlay(), 'transition');
    animatedClose = duration > 0;
    return duration;
  });

  function onCloseAutoFocus(event: Event): void {
    // Reka already returned focus when Presence became false.
    if (!open() && animatedClose) event.preventDefault();
  }

  return { leaving, onCloseAutoFocus };
}

// Reka waits for animationend after detecting a new animation name. A hidden
// document may never deliver it, so finish the same exit after a bounded wait.
export function finishPresenceLeave(event: Event): void {
  const panel = event.currentTarget;
  if (!(panel instanceof HTMLElement)) return;
  const name = getComputedStyle(panel).animationName;
  if (!name || name === 'none') return;
  const end = () => {
    clearTimeout(timer);
    panel.removeEventListener('enter', end);
    panel.removeEventListener('animationend', onEnd);
  };
  const onEnd = (finished: AnimationEvent) => {
    if (finished.target === panel && finished.animationName === name) end();
  };
  const timer = setTimeout(
    () => {
      end();
      if (panel.isConnected) panel.dispatchEvent(Object.assign(new Event('animationend'), { animationName: name }));
    },
    motionTime(panel, 'animation') + 50
  );
  panel.addEventListener('enter', end);
  panel.addEventListener('animationend', onEnd);
}
