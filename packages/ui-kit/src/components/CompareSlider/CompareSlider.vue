<script setup lang="ts">
import { ChevronsLeftRight } from '@lucide/vue';
import { computed } from 'vue';
import { t } from '../../i18n';
import type { CompareSliderProps } from './types';

defineProps<CompareSliderProps>();
defineSlots<{ before(): unknown; after(): unknown }>();
/** Share of the width taken by `before`, 0–100. */
const value = defineModel<number>({ default: 50 });

const position = computed(() => Math.min(100, Math.max(0, value.value)));

function move(event: Event): void {
  if (event.target instanceof HTMLInputElement) value.value = Number(event.target.value);
}
</script>

<template>
  <div class="ui-compare-slider" :style="{ '--compare-position': `${position}%` }">
    <div class="ui-compare-slider__layer">
      <slot name="after" />
    </div>
    <div class="ui-compare-slider__layer ui-compare-slider__layer--before">
      <slot name="before" />
    </div>
    <input
      class="ui-compare-slider__input"
      type="range"
      min="0"
      max="100"
      step="0.5"
      :value="position"
      :aria-label="label"
      :aria-valuetext="t('Граница на {position} %', { position: Math.round(position) })"
      @input="move"
    />
    <span class="ui-compare-slider__divider" aria-hidden="true">
      <span class="ui-compare-slider__grip"><ChevronsLeftRight /></span>
    </span>
  </div>
</template>
