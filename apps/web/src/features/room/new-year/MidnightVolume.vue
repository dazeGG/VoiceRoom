<script setup lang="ts">
import { IconButton, Slider } from '@voiceroom/ui-kit/components';
import { Volume2, VolumeX } from '@lucide/vue';
import { t } from '@/shared/i18n';
import { useMidnightStore } from './midnight.store';

// How loud the greeting is, for as long as there is something to hear.
defineProps<{ size: 28 | 40 | 44; variant?: 'filled'; vertical?: boolean }>();
const midnight = useMidnightStore();
</script>

<template>
  <!-- Not a tap on the scene: on a phone that shows the dock. -->
  <div v-if="midnight.sounding" class="midnight-volume" :class="{ 'midnight-volume--vertical': vertical }" @click.stop>
    <Slider
      class="midnight-volume__slider"
      :size="size === 44 ? 'lg' : 'md'"
      :orientation="vertical ? 'vertical' : 'horizontal'"
      :model-value="midnight.volume"
      :aria-label="t('Громкость поздравления')"
      :aria-value-text="`${midnight.volume}%`"
      @value-change="midnight.setVolume"
    />
    <IconButton
      :label="midnight.volume > 0 ? t('Выключить звук поздравления') : t('Включить звук поздравления')"
      :variant="variant"
      :size="size"
      :tooltip="false"
      @click="midnight.toggleVolume"
    >
      <Volume2 v-if="midnight.volume > 0" aria-hidden="true" />
      <VolumeX v-else aria-hidden="true" />
    </IconButton>
  </div>
</template>
