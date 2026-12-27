<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, useTemplateRef } from 'vue';
import type { WaveformBarsProps } from './types';

/** The narrowest a filling bar and its gap stay legible, in pixels. */
const FILL_PITCH = 4;

const props = withDefaults(defineProps<WaveformBarsProps>(), { size: 'md' });

const root = useTemplateRef<HTMLElement>('root');
/** How many filling bars the width takes; unknown until it is measured. */
const room = ref(0);

const bars = computed(() => {
  const count = props.peaks.length;
  if (!props.fill || !room.value || room.value >= count) return props.peaks;
  // Neighbours merge into one bar as tall as the loudest of them.
  return Array.from({ length: room.value }, (_, index) =>
    Math.max(
      ...props.peaks.slice(Math.floor((index * count) / room.value), Math.floor(((index + 1) * count) / room.value))
    )
  );
});

const played = computed(() =>
  props.live ? 0 : Math.round(Math.min(1, Math.max(0, props.progress)) * bars.value.length)
);

let observer: ResizeObserver | undefined;

onMounted(() => {
  if (!props.fill || !root.value || typeof ResizeObserver === 'undefined') return;
  observer = new ResizeObserver(([entry]) => {
    const width = entry?.contentRect.width ?? 0;
    room.value = width ? Math.max(1, Math.floor(width / FILL_PITCH)) : 0;
  });
  observer.observe(root.value);
});

onBeforeUnmount(() => observer?.disconnect());
</script>

<template>
  <span
    ref="root"
    class="ui-waveform"
    :class="[`ui-waveform--${size}`, { 'ui-waveform--fill': fill, 'ui-waveform--live': live }]"
    aria-hidden="true"
  >
    <span
      v-for="(peak, index) in bars"
      :key="index"
      class="ui-waveform__bar"
      :class="{ 'ui-waveform__bar--played': index < played }"
      :style="{ height: `${Math.min(100, Math.max(0, peak))}%` }"
    />
  </span>
</template>
