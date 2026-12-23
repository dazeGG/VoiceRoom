<script setup lang="ts">
import { computed } from 'vue';

import { decorMotionEnabled, paceDecorMotion } from '../../decor-motion';
import type { SnowfallProps } from './types';

const props = withDefaults(defineProps<SnowfallProps>(), { count: 34, crystals: true });

// Sizes are grid tokens; positions and timings are spread by fixed arithmetic so
// the snow looks scattered but never changes between renders.
const DOT_SIZES = ['var(--space-2)', 'var(--space-2)', 'var(--space-4)', 'var(--space-4)', 'var(--space-6)'];
const CRYSTAL_SIZES = ['var(--icon-24)', 'var(--icon-16)', 'var(--icon-20)', 'var(--icon-16)', 'var(--size-28)'];
const CRYSTAL_SPOTS: ReadonlyArray<readonly [x: number, y: number, turn: number]> = [
  [11, 74, 10],
  [42, 82, 35],
  [88, 14, 20],
  [69, 5, 5],
  [56, 92, 40]
];

const dots = computed(() =>
  Array.from({ length: props.count }, (_, i) => {
    const depth = i % DOT_SIZES.length;
    const duration = 42 - depth * 4 + ((i * 7) % 9);
    return {
      style: {
        '--x': String(((i * 293) % 1000) / 10),
        '--y': String(Math.round((((i * 157 + (i % 3) * 61) % 760) / 760) * 100)),
        '--size': DOT_SIZES[depth] ?? DOT_SIZES[0],
        '--alpha': String(0.18 + (i % 4) * 0.08),
        '--duration': `${duration}s`,
        '--delay': `-${(i * 3.7) % duration}s`,
        '--sway': `calc(var(--space-4) * ${2 + (i % 5)})`,
        '--sway-duration': `${5 + ((i * 3) % 8)}s`,
        '--sway-delay': `-${i * 1.7}s`
      }
    };
  })
);

const crystalItems = computed(() =>
  props.crystals
    ? CRYSTAL_SPOTS.map(([x, y, turn], i) => {
        const duration = 70 + i * 9;
        return {
          style: {
            '--x': String(x),
            '--y': String(y),
            '--turn': `${turn}deg`,
            '--size': CRYSTAL_SIZES[i % CRYSTAL_SIZES.length] ?? CRYSTAL_SIZES[0],
            '--duration': `${duration}s`,
            '--delay': `-${(i * 17) % duration}s`,
            '--sway': `calc(var(--space-8) * ${2 + (i % 3)})`,
            '--sway-duration': `${8 + i * 2}s`,
            '--sway-delay': `-${i * 4}s`,
            '--spin': i % 2 ? '-180deg' : '180deg'
          }
        };
      })
    : []
);
</script>

<template>
  <div
    :class="['ui-snowfall', { 'ui-snowfall--still': !decorMotionEnabled }]"
    aria-hidden="true"
    @animationstart="paceDecorMotion"
  >
    <div class="ui-snowfall__gust">
      <span v-for="(dot, index) in dots" :key="`dot-${index}`" class="ui-snowfall__flake" :style="dot.style"></span>
      <svg
        v-for="(crystal, index) in crystalItems"
        :key="`crystal-${index}`"
        class="ui-snowfall__crystal"
        viewBox="0 0 24 24"
        :style="crystal.style"
      >
        <g class="ui-snowfall__spin">
          <path
            v-for="angle in [0, 60, 120, 180, 240, 300]"
            :key="angle"
            class="ui-snowfall__crystal-arm"
            d="M12 12V2.5M12 6 9.6 3.8M12 6l2.4-2.2"
            :transform="`rotate(${angle} 12 12)`"
          />
        </g>
      </svg>
    </div>
  </div>
</template>
