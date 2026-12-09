<script setup lang="ts">
import { computed } from 'vue';

import { lightTreeShape } from './light-tree-shape';
import type { LightTreeProps } from './types';

const props = withDefaults(defineProps<LightTreeProps>(), { size: 220, drift: true, twinkle: true });

const shape = lightTreeShape();
const width = computed(() => props.size);
const height = computed(() => Math.round((props.size * 280) / 220));
</script>

<template>
  <svg
    :class="['ui-light-tree', { 'ui-light-tree--twinkle': twinkle }]"
    viewBox="0 0 220 280"
    :width="width"
    :height="height"
    aria-hidden="true"
  >
    <ellipse class="ui-light-tree__halo" cx="110" cy="150" rx="104" ry="120" />
    <path class="ui-light-tree__wire" :d="shape.wire" />
    <circle
      v-for="(light, index) in shape.back"
      :key="`back-${index}`"
      :class="['ui-light-tree__back', `ui-light-tree__light--${light.tone}`]"
      :cx="light.x"
      :cy="light.y"
      :r="light.r"
    />
    <g v-if="drift">
      <path
        class="ui-light-tree__drift"
        d="M4 278 Q14 258 48 260 Q78 248 110 254 Q146 246 176 258 Q208 256 216 278 Z"
      />
      <path class="ui-light-tree__ridge" d="M30 262 Q60 252 92 256" />
      <path class="ui-light-tree__ridge ui-light-tree__ridge--thin" d="M128 252 Q158 248 186 258" />
    </g>
    <g
      v-for="(light, index) in shape.front"
      :key="`front-${index}`"
      :class="{ 'ui-light-tree__twinkle': light.twinkle }"
      :style="light.twinkle ? { animationDuration: light.duration, animationDelay: light.delay } : undefined"
    >
      <circle
        :class="['ui-light-tree__glow', `ui-light-tree__light--${light.tone}`]"
        :cx="light.x"
        :cy="light.y"
        :r="light.glow"
      />
      <circle :class="`ui-light-tree__light--${light.tone}`" :cx="light.x" :cy="light.y" :r="light.r" />
    </g>
    <circle class="ui-light-tree__star-glow" cx="110" cy="24" r="16" />
    <path class="ui-light-tree__star" d="M110 8 Q112 22 126 24 Q112 26 110 40 Q108 26 94 24 Q108 22 110 8 Z" />
    <circle class="ui-light-tree__star-core" cx="110" cy="24" r="2.4" />
  </svg>
</template>
