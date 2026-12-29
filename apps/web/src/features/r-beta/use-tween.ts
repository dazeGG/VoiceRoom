import { onBeforeUnmount, onMounted, ref } from 'vue';

const calm = () => typeof matchMedia !== 'function' || matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * A finite clock from 0 to 1, eased out: the numbers and bars of one
 * comparison move on it together. Where motion is unwelcome it starts at 1.
 */
export function useTween(delayMs: number, durationMs: number) {
  const progress = ref(1);
  let frame = 0;

  function stop(): void {
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
  }

  function run(): void {
    stop();
    if (calm()) {
      progress.value = 1;
      return;
    }
    progress.value = 0;
    let start: number | undefined;
    const tick = (now: number) => {
      start ??= now + delayMs;
      const done = Math.min(1, Math.max(0, (now - start) / durationMs));
      progress.value = 1 - (1 - done) ** 3;
      frame = done < 1 ? requestAnimationFrame(tick) : 0;
    };
    frame = requestAnimationFrame(tick);
  }

  onMounted(run);
  onBeforeUnmount(stop);
  return { progress, run };
}
