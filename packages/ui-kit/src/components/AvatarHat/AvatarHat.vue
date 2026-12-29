<script setup lang="ts">
import { computed } from 'vue';
import type { HatId } from '@voiceroom/shared/contracts/hats';

import { decorMotionEnabled, paceDecorMotion } from '../../decor-motion';
import {
  ANTLER_BULBS,
  HAT_ART,
  HAT_PLACEMENT,
  hatOrigin,
  MIDNIGHT_STARS,
  PARTY_CONFETTI,
  SWAYING_HATS,
  starPath
} from './hat-art';
import type { AvatarHatProps } from './types';

const props = withDefaults(defineProps<AvatarHatProps>(), { motion: 'still' });

// A ghost is a hat faded and grey, without its effect; it never moves.
const ghost = computed(() => props.hat === 'ghost' || props.hat === 'ghost-midnight');
const art = computed<HatId>(() => {
  if (props.hat === 'ghost') return 'santa';
  return props.hat === 'ghost-midnight' ? 'midnight' : props.hat;
});
const placement = computed(() => HAT_PLACEMENT[art.value]);
const artStyle = computed(() => {
  const origin = hatOrigin(placement.value);
  return {
    '--hat-left': String(placement.value.left),
    '--hat-top': String(placement.value.top),
    '--hat-width': String(placement.value.w),
    '--hat-origin': `${origin.x.toFixed(2)}% ${origin.y.toFixed(2)}%`
  };
});
const playedMotion = computed(() => (!ghost.value && decorMotionEnabled.value ? props.motion : 'still'));
const sways = computed(() => playedMotion.value === 'loop' && SWAYING_HATS.includes(art.value));
const bulbs = computed(() =>
  ANTLER_BULBS.map(([x, y, tone], i) => ({ x: x * 100, y: y * 100, tone, delay: -((i * 0.37) % 1.4) }))
);
const stars = computed(() => MIDNIGHT_STARS.map((star) => ({ ...star, d: starPath(star.x, star.y, star.r) })));
</script>

<template>
  <span
    :class="['ui-avatar-hat', `ui-avatar-hat--${playedMotion}`, { 'ui-avatar-hat--ghost': ghost }]"
    :data-hat="hat"
    aria-hidden="true"
    @animationstart="paceDecorMotion"
  >
    <span class="ui-avatar-hat__art" :style="artStyle">
      <img
        :src="HAT_ART[art]"
        alt=""
        draggable="false"
        :class="['ui-avatar-hat__img', { 'ui-avatar-hat__img--sway': sways }]"
      />
    </span>
    <svg class="ui-avatar-hat__fx" viewBox="-40 -90 180 200">
      <template v-if="hat === 'antlers'">
        <g
          v-for="(bulb, index) in bulbs"
          :key="index"
          :class="['ui-avatar-hat__bulb', `ui-avatar-hat__tone--${bulb.tone}`]"
          :style="{ '--fx-delay': `${bulb.delay.toFixed(2)}s` }"
        >
          <circle class="ui-avatar-hat__glow" :cx="bulb.x.toFixed(1)" :cy="bulb.y.toFixed(1)" r="3.6" />
          <circle class="ui-avatar-hat__core" :cx="bulb.x.toFixed(1)" :cy="bulb.y.toFixed(1)" r="1.6" />
        </g>
      </template>
      <template v-else-if="hat === 'midnight'">
        <path
          v-for="(star, index) in stars"
          :key="index"
          :d="star.d"
          :class="['ui-avatar-hat__star', `ui-avatar-hat__tone--${star.tone}`]"
          :style="{ '--fx-delay': `${star.delay}s` }"
        />
      </template>
      <template v-else-if="hat === 'party'">
        <rect
          v-for="(piece, index) in PARTY_CONFETTI"
          :key="index"
          :x="piece.x"
          :y="piece.y"
          :width="piece.w"
          :height="piece.h"
          rx="1"
          :class="['ui-avatar-hat__confetto', `ui-avatar-hat__tone--${piece.tone}`]"
          :style="{ '--fx-delay': `${piece.delay}s` }"
        />
      </template>
    </svg>
  </span>
</template>
