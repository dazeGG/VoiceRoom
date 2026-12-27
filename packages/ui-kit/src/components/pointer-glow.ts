/**
 * `pointermove` handler of a surface with a soft light under the pointer: writes where the mouse is,
 * for the `pointer-glow` mixin to draw it there. A finger and a pen leave no light.
 */
export function followPointer(event: PointerEvent): void {
  const surface = event.currentTarget;
  if (event.pointerType !== 'mouse' || !(surface instanceof HTMLElement)) return;
  const box = surface.getBoundingClientRect();
  surface.style.setProperty('--ui-glow-x', `${event.clientX - box.left}px`);
  surface.style.setProperty('--ui-glow-y', `${event.clientY - box.top}px`);
}
