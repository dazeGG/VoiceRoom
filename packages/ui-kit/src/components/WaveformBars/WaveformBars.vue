<script setup lang="ts">
import { computed } from 'vue';
import type { WaveformBarsProps } from './types';

const props = withDefaults(defineProps<WaveformBarsProps>(), { size: 'md' });
const played = computed(() => Math.round(Math.min(1, Math.max(0, props.progress)) * props.peaks.length));
</script>

<template>
  <span class="ui-waveform" :class="`ui-waveform--${size}`" aria-hidden="true">
    <span
      v-for="(peak, index) in peaks"
      :key="index"
      class="ui-waveform__bar"
      :class="{ 'ui-waveform__bar--played': index < played }"
      :style="{ height: `${Math.min(100, Math.max(0, peak))}%` }"
    />
  </span>
</template>
