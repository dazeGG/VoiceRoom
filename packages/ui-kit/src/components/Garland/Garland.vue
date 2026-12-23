<script setup lang="ts">
import { computed, ref, useTemplateRef, watchEffect } from 'vue';

import { decorMotionEnabled, paceDecorMotion } from '../../decor-motion';
import { garlandShape } from './garland-shape';
import type { GarlandProps } from './types';

const props = withDefaults(defineProps<GarlandProps>(), { seed: 7, twinkle: false });

const svg = useTemplateRef<SVGSVGElement>('svg');
const width = ref(0);
const shape = computed(() => garlandShape(props.seed, width.value));

watchEffect(
  (onCleanup) => {
    const element = svg.value;
    if (!element) return;
    if (typeof ResizeObserver === 'undefined') {
      width.value = element.getBoundingClientRect().width;
      return;
    }
    const observer = new ResizeObserver(([entry]) => {
      if (entry) width.value = entry.contentRect.width;
    });
    observer.observe(element);
    onCleanup(() => observer.disconnect());
  },
  { flush: 'post' }
);
</script>

<template>
  <svg
    ref="svg"
    :class="['ui-garland', { 'ui-garland--twinkle': twinkle && decorMotionEnabled }]"
    aria-hidden="true"
    @animationstart="paceDecorMotion"
  >
    <path class="ui-garland__wire" :d="shape.wire" fill="none" />
    <g
      v-for="(bulb, index) in shape.bulbs"
      :key="index"
      :class="['ui-garland__bulb', `ui-garland__bulb--${bulb.colour}`]"
      :transform="bulb.transform"
    >
      <g
        class="ui-garland__lit"
        :style="twinkle ? { animationDuration: `${bulb.duration}s`, animationDelay: `${bulb.delay}s` } : undefined"
      >
        <circle v-if="bulb.glow" class="ui-garland__glow" cx="0" cy="6.2" r="7" />
        <ellipse class="ui-garland__glass" cx="0" cy="6.2" rx="2.7" ry="4" />
      </g>
      <rect class="ui-garland__cap" x="-1.6" y="-0.5" width="3.2" height="3" rx="0.6" />
    </g>
  </svg>
</template>
