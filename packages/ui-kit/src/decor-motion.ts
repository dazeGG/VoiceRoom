import { readonly, shallowRef } from 'vue';

// Endless decorative motion (New Year hats, snow, lights, the border of a highlighted button) runs at its own low frame rate.
// Left to CSS, one endless animation makes the browser draw a frame on every display refresh:
// a few hats on a 240 Hz screen kept half a CPU core busy. Moving it to the compositor does not
// help, because the frames themselves are the cost. So decor pauses its CSS animations and one
// shared timer advances them together. It rests while nobody can see the window, so decor
// costs nothing behind a full-screen game.
const FRAME_MS = 1000 / 24;

const enabled = shallowRef(true);

/** Whether seasonal decor may move at all. Its components read it; the app sets it from its settings. */
export const decorMotionEnabled = readonly(enabled);

export function setDecorMotion(on: boolean): void {
  enabled.value = on;
}

// The host may know more than the page: the desktop app sees a game covering its window.
let readVisible = (): boolean => !document.hidden;

export function setDecorVisibilityReader(reader: () => boolean): void {
  readVisible = reader;
}

export function isDecorVisible(): boolean {
  return readVisible();
}

const paced = new Set<Animation>();
let timer: ReturnType<typeof setInterval> | undefined;
let last = 0;

function advance(): void {
  const now = performance.now();
  // After a pause the decor continues from where it stopped instead of jumping.
  const elapsed = Math.min(now - last, 100);
  last = now;
  if (!isDecorVisible()) return;
  for (const animation of paced) {
    // The browser cancels a CSS animation when its element or its rule goes away.
    if (animation.playState !== 'paused' || typeof animation.currentTime !== 'number') paced.delete(animation);
    else animation.currentTime += elapsed;
  }
  if (paced.size > 0) return;
  clearInterval(timer);
  timer = undefined;
}

/** `animationstart` handler for the root of a decor component: takes over the endless animations inside it. */
export function paceDecorMotion(event: AnimationEvent): void {
  if (!(event.target instanceof Element)) return;
  for (const animation of event.target.getAnimations()) {
    if (animation.effect?.getTiming().iterations !== Infinity) continue;
    animation.pause();
    paced.add(animation);
  }
  if (paced.size === 0 || timer !== undefined) return;
  last = performance.now();
  timer = setInterval(advance, FRAME_MS);
}
