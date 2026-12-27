// An on-screen keyboard covers the page without resizing it (iOS). While it is
// up, the root carries `keyboard--open` and the visible height and offset, and
// the styles fit the conversation into what can be seen.

import { onBeforeUnmount, onMounted, readonly, ref, watch } from 'vue';

/** Smaller differences are browser bars, not a keyboard. */
const KEYBOARD_MIN = 120;

let lastKeyboardHeight = 0;

/** The keyboard's height as last seen, for a panel that opens in its place. */
export function keyboardPanelHeight(): number {
  return lastKeyboardHeight || Math.round(window.innerHeight * 0.4);
}

function typing(): boolean {
  const element = document.activeElement;
  return element instanceof HTMLElement && element.matches('input, textarea, [contenteditable="true"]');
}

export function useVisualViewport(enabled: () => boolean) {
  const keyboardOpen = ref(false);
  const root = document.documentElement;

  function clear(): void {
    keyboardOpen.value = false;
    root.classList.remove('keyboard--open');
    root.style.removeProperty('--vr-visual-height');
    root.style.removeProperty('--vr-visual-top');
  }

  function update(): void {
    const viewport = window.visualViewport;
    if (!viewport || !enabled()) {
      if (keyboardOpen.value) clear();
      return;
    }
    const covered = window.innerHeight - viewport.height;
    // A pinch zoom shrinks the visual viewport too, and is left alone.
    if (viewport.scale > 1.05 || covered < KEYBOARD_MIN || !typing()) {
      if (keyboardOpen.value) clear();
      return;
    }
    lastKeyboardHeight = Math.round(covered);
    keyboardOpen.value = true;
    root.classList.add('keyboard--open');
    root.style.setProperty('--vr-visual-height', `${Math.round(viewport.height)}px`);
    root.style.setProperty('--vr-visual-top', `${Math.round(viewport.offsetTop)}px`);
  }

  onMounted(() => {
    window.visualViewport?.addEventListener('resize', update);
    window.visualViewport?.addEventListener('scroll', update);
    document.addEventListener('focusin', update);
    update();
  });
  watch(enabled, update);
  onBeforeUnmount(() => {
    window.visualViewport?.removeEventListener('resize', update);
    window.visualViewport?.removeEventListener('scroll', update);
    document.removeEventListener('focusin', update);
    if (keyboardOpen.value) clear();
  });

  return { keyboardOpen: readonly(keyboardOpen) };
}
