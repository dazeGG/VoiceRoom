<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { IconButton } from '@voiceroom/ui-kit/components';
import { X } from '@lucide/vue';
import FireGoat from '@/shared/components/FireGoat.vue';
import { t } from '@/shared/i18n';
import { useMobileCallUiStore } from '../mobile-call-ui.store';
import MidnightVolume from './MidnightVolume.vue';
import { useMidnightStore } from './midnight.store';

// The greeting in one line, over the tiles: while cameras or a screen keep them.
const midnight = useMidnightStore();
const mobileCall = useMobileCallUiStore();
const counting = computed(() => midnight.phase === 'count');

const pointer = ref(false);
const focus = ref(false);
function hold(): void {
  midnight.hold(pointer.value || focus.value);
}
function over(value: boolean): void {
  pointer.value = value;
  hold();
}
function focused(value: boolean): void {
  focus.value = value;
  hold();
}
onMounted(hold);
onBeforeUnmount(() => midnight.hold(false));
</script>

<template>
  <div
    class="midnight-strip"
    @pointerenter="over(true)"
    @pointerleave="over(false)"
    @focusin="focused(true)"
    @focusout="focused(false)"
  >
    <div class="midnight-strip__goat">
      <div class="midnight-strip__drawing">
        <FireGoat :offset="midnight.videoOffset" :still="midnight.still" />
      </div>
    </div>
    <div
      v-if="counting"
      class="midnight-strip__count"
      role="timer"
      aria-live="off"
      :aria-label="t('До Нового года {p0} с', { p0: midnight.secondsLeft })"
    >
      <span class="midnight-strip__title">{{ t('До Нового года') }}</span>
      <span class="midnight-strip__seconds">{{ midnight.secondsLeft }}</span>
    </div>
    <div v-else class="midnight-strip__words">
      <p class="midnight-strip__title">{{ t('С Новым годом') }}</p>
      <p class="midnight-strip__text">{{ midnight.shortText }}</p>
    </div>
    <MidnightVolume class="midnight-strip__volume" :size="mobileCall.enabled ? 44 : 28" />
    <IconButton
      class="midnight-strip__close"
      :label="counting ? t('Закрыть отсчёт') : t('Закрыть поздравление')"
      :size="mobileCall.enabled ? 44 : 28"
      :tooltip="false"
      @click="midnight.collapse"
    >
      <X aria-hidden="true" />
    </IconButton>
  </div>
</template>
