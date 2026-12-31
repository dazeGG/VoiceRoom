<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, shallowRef } from 'vue';
import { useScreenUiStore } from '@voiceroom/call/engine/core/screen-ui.store';
import { Fireworks } from '@voiceroom/ui-kit/components';
import { useAppearanceStore } from '@/shared/appearance/appearance.store';
import { GOAT_CUE_SECONDS } from '@/shared/season/goat-assets';
import { t } from '@/shared/i18n';
import { useMidnightStore } from './midnight.store';

const props = defineProps<{ screenStage?: HTMLElement | null }>();
const midnight = useMidnightStore();
const appearance = useAppearanceStore();
const screenUi = useScreenUiStore();

const fullscreenElement = shallowRef<Element | null>(null);
const fullscreen = computed(() => Boolean(props.screenStage && fullscreenElement.value === props.screenStage));
// Keep screen controls above the sky in both the room and native fullscreen.
const target = computed(() => {
  const visible = fullscreen.value || screenUi.stageVisible;
  const stage = props.screenStage;
  return visible && stage?.isConnected ? stage : null;
});
const salute = computed(() => midnight.phase === 'greeting' && appearance.festiveDecor && !midnight.still);

function followFullscreen(): void {
  fullscreenElement.value = document.fullscreenElement ?? null;
}
onMounted(() => {
  followFullscreen();
  document.addEventListener('fullscreenchange', followFullscreen);
});
onBeforeUnmount(() => document.removeEventListener('fullscreenchange', followFullscreen));

const sinceMidnight = () => midnight.videoOffset() - GOAT_CUE_SECONDS;
</script>

<template>
  <Teleport :to="target ?? 'body'" :disabled="!target">
    <div v-if="midnight.skyActive && (midnight.phase === 'count' || salute || fullscreen)" class="midnight-sky">
      <Fireworks v-if="salute" :elapsed="sinceMidnight" />
      <span v-if="midnight.phase === 'count'" class="midnight-sky__seconds" aria-hidden="true">{{
        midnight.secondsLeft
      }}</span>
      <span v-else-if="fullscreen" class="midnight-sky__title">{{ t('С Новым годом') }}</span>
    </div>
  </Teleport>
</template>
