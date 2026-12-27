<script setup lang="ts">
import { onBeforeUnmount, onMounted, useTemplateRef, watch } from 'vue';

import { decorMotionEnabled, isDecorVisible } from '../../decor-motion';
import { SALUTE_FROM, strokesAt, type FireworkColor } from './salute';
import type { FireworksProps } from './types';

const props = defineProps<FireworksProps>();

const COLORS: ReadonlyArray<Exclude<FireworkColor, 'white'>> = ['red', 'amber', 'ice', 'lime', 'violet'];
/** Sharper than this costs a phone more than it shows. */
const MAX_DENSITY = 2;
/** The film of the goat has as many. */
const FRAME_MS = 1000 / 30;

const canvas = useTemplateRef<HTMLCanvasElement>('canvas');
let frame = 0;
let timer: ReturnType<typeof setTimeout> | undefined;
let drawnAt = -Infinity;
let reducedMotion: MediaQueryList | undefined;

function draw(time: number): void {
  const element = canvas.value;
  const context = element?.getContext('2d');
  if (!element || !context) return;
  const { clientWidth: width, clientHeight: height } = element;
  const density = Math.min(window.devicePixelRatio || 1, MAX_DENSITY);
  const [pixelWidth, pixelHeight] = [Math.round(width * density), Math.round(height * density)];
  if (element.width !== pixelWidth || element.height !== pixelHeight) {
    element.width = pixelWidth;
    element.height = pixelHeight;
  }
  context.setTransform(density, 0, 0, density, 0, 0);
  context.clearRect(0, 0, width, height);
  const style = getComputedStyle(element);
  const paint = new Map<FireworkColor, string>(
    COLORS.map((color) => [color, style.getPropertyValue(`--vr-festive-bulb-${color}`).trim()])
  );
  context.lineCap = 'round';
  for (const { points, width: thickness, alpha, color } of strokesAt(time, width, height)) {
    context.globalAlpha = alpha;
    context.strokeStyle = paint.get(color) || 'white';
    context.lineWidth = thickness;
    context.beginPath();
    for (let index = 0; index < points.length; index += 4) {
      context.moveTo(points[index] ?? 0, points[index + 1] ?? 0);
      context.lineTo(points[index + 2] ?? 0, points[index + 3] ?? 0);
    }
    context.stroke();
  }
  context.globalAlpha = 1;
}

function run(): void {
  if (!decorMotionEnabled.value || reducedMotion?.matches) return;
  if (!isDecorVisible()) {
    // The host supplies a reader without change events.
    timer = setTimeout(run, 250);
    return;
  }
  const time = props.elapsed();
  if (time < SALUTE_FROM) {
    timer = setTimeout(run, (SALUTE_FROM - time) * 1000);
    return;
  }
  const now = performance.now();
  if (now - drawnAt >= FRAME_MS - 2) {
    drawnAt = now;
    draw(time);
  }
  frame = requestAnimationFrame(run);
}

function stop(): void {
  clearTimeout(timer);
  cancelAnimationFrame(frame);
}

function restart(): void {
  stop();
  run();
}

watch(decorMotionEnabled, restart);
onMounted(() => {
  reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)');
  reducedMotion?.addEventListener?.('change', restart);
  run();
});
onBeforeUnmount(() => {
  stop();
  reducedMotion?.removeEventListener?.('change', restart);
});
</script>

<template>
  <canvas ref="canvas" class="ui-fireworks" aria-hidden="true"></canvas>
</template>
