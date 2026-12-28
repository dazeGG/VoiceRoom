<script setup lang="ts">
// Two bars: what the app takes now, and what R takes of it. The second runs
// down to its place once. The same is said in words beside it.
import { Progress } from '@voiceroom/ui-kit/components';
import { computed } from 'vue';
import { useTween } from './use-tween';

const props = defineProps<{
  /** How many times less R takes. */
  gain: number;
  caption?: string;
}>();

const { progress } = useTween(450, 900);
const share = computed(() => 100 - (100 - 100 / props.gain) * progress.value);
</script>

<template>
  <div class="r-race" aria-hidden="true">
    <div class="r-race__row">
      <span>VoiceRoom</span>
      <Progress label="" variant="meter" size="lg" tone="strong" :value="100" />
    </div>
    <div class="r-race__row r-race__row--r">
      <span>VoiceRoom R</span>
      <Progress label="" variant="meter" size="lg" tone="beta" :value="share" />
    </div>
    <span v-if="caption" class="r-race__caption">{{ caption }}</span>
  </div>
</template>
