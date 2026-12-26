<script setup lang="ts">
import { onBeforeUnmount, onMounted, useTemplateRef } from 'vue';

import { decorMotionEnabled } from '../../decor-motion';
import { SALUTE_FROM, SALUTE_TO, sparksAt, type FireworkColor } from './salute';
import type { FireworksProps } from './types';

const props = defineProps<FireworksProps>();

const COLORS: readonly FireworkColor[] = ['red', 'amber', 'ice', 'lime', 'violet'];
/** Sharper than this costs a phone more than it shows. */
const MAX_DENSITY = 2;
/** The film of the goat has as many. */
const FRAME_MS = 1000 / 30;

const canvas = useTemplateRef<HTMLCanvasElement>('canvas');
let frame = 0;
let timer: ReturnType<typeof setTimeout> | undefined;
let drawnAt = -Infinity;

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
  const paint = new Map(COLORS.map((color) => [color, style.getPropertyValue(`--vr-festive-bulb-${color}`).trim()]));
  for (const { x, y, radius, alpha, color } of sparksAt(time, width, height)) {
    context.globalAlpha = alpha;
    context.fillStyle = paint.get(color) || 'white';
    context.beginPath();
    context.arc(x, y, radius, 0, 2 * Math.PI);
    context.fill();
  }
  context.globalAlpha = 1;
}

function run(): void {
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
  // The last call leaves the sky clear, and nothing runs after it.
  if (time <= SALUTE_TO) frame = requestAnimationFrame(run);
}

onMounted(() => {
  const still = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (decorMotionEnabled.value && !still) run();
});
onBeforeUnmount(() => {
  clearTimeout(timer);
  cancelAnimationFrame(frame);
});
</script>

<template>
  <canvas ref="canvas" class="ui-fireworks" aria-hidden="true"></canvas>
</template>
