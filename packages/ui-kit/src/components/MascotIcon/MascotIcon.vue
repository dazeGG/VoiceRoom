<script setup lang="ts">
import { useId } from 'vue';

import type { MascotIconProps } from './types';

withDefaults(defineProps<MascotIconProps>(), { variant: 'blink', size: 44, tone: 'accent', festive: false });

const uid = useId();
const maskId = `mascot-band-${uid}`;
const headPath = 'M20 38 L20 10 L41 29 L59 29 L80 10 L80 38 Q85 46 85 56 Q85 86 50 86 Q15 86 15 56 Q15 46 20 38 Z';
</script>

<template>
  <svg
    :class="[
      'ui-mascot-icon',
      `ui-mascot-icon--${variant}`,
      {
        'ui-mascot-icon--brand': tone === 'brand',
        'ui-mascot-icon--beta': tone === 'beta',
        'ui-mascot-icon--festive': festive && variant !== 'scare'
      }
    ]"
    viewBox="0 0 100 100"
    :width="size"
    :height="size"
    aria-hidden="true"
  >
    <defs>
      <mask :id="maskId">
        <rect width="100" height="100" fill="white" />
        <rect x="10" y="44" width="80" height="22" fill="black" />
      </mask>
    </defs>

    <g v-if="variant === 'scare'" class="ui-mascot-icon__scare">
      <path class="ui-mascot-icon__head" :mask="`url(#${maskId})`" :d="headPath" />
      <g class="ui-mascot-icon__eyes-fade">
        <circle cx="38" cy="55" r="6.5" class="ui-mascot-icon__eye" />
        <circle cx="62" cy="55" r="6.5" class="ui-mascot-icon__eye" />
      </g>
      <g class="ui-mascot-icon__x-fade">
        <path d="M32.5 49.5 L43.5 60.5 M43.5 49.5 L32.5 60.5" />
        <path d="M56.5 49.5 L67.5 60.5 M67.5 49.5 L56.5 60.5" />
      </g>
    </g>
    <template v-else>
      <path class="ui-mascot-icon__head" :mask="`url(#${maskId})`" :d="headPath" />
      <g class="ui-mascot-icon__eyes">
        <circle cx="38" cy="55" r="6.5" class="ui-mascot-icon__eye" />
        <circle cx="62" cy="55" r="6.5" class="ui-mascot-icon__eye" />
      </g>
      <g v-if="festive" class="ui-mascot-icon__hat" transform="translate(63 30) rotate(16)">
        <path
          class="ui-mascot-icon__hat-cap"
          d="M-24 -4 C-18 -30 6 -44 26 -36 C34 -33 40 -24 38 -14 C30 -22 22 -20 22 -4 Z"
        />
        <rect class="ui-mascot-icon__hat-trim" x="-28" y="-6.5" width="56" height="13" rx="6.5" />
        <circle class="ui-mascot-icon__hat-trim" cx="38" cy="-14" r="7" />
      </g>
    </template>
  </svg>
</template>
