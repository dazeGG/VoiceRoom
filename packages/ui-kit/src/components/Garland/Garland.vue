<script setup lang="ts">
import { computed } from 'vue';

import { GARLAND_HEIGHT, garlandShape } from './garland-shape';
import type { GarlandProps } from './types';

const props = withDefaults(defineProps<GarlandProps>(), { seed: 7, twinkle: false });

const shape = computed(() => garlandShape(props.seed));
</script>

<template>
  <svg :class="['ui-garland', { 'ui-garland--twinkle': twinkle }]" :height="GARLAND_HEIGHT" aria-hidden="true">
    <path class="ui-garland__wire" :d="shape.wire" fill="none" />
    <g
      v-for="(bulb, index) in shape.bulbs"
      :key="index"
      :class="['ui-garland__bulb', `ui-garland__bulb--${bulb.colour}`]"
      :transform="bulb.transform"
    >
      <g class="ui-garland__lit" :style="{ animationDuration: `${bulb.duration}s`, animationDelay: `${bulb.delay}s` }">
        <circle v-if="bulb.glow" class="ui-garland__glow" cx="0" cy="6.2" r="7" />
        <ellipse class="ui-garland__glass" cx="0" cy="6.2" rx="2.7" ry="4" />
      </g>
      <rect class="ui-garland__cap" x="-1.6" y="-0.5" width="3.2" height="3" rx="0.6" />
    </g>
  </svg>
</template>
