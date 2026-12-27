<script setup lang="ts">
import { X } from '@lucide/vue';
import { computed, defineAsyncComponent } from 'vue';
import { Button, Dialog, Fireworks, IconButton, Snowfall } from '@voiceroom/ui-kit/components';
import { decorMotionEnabled, paceDecorMotion } from '@voiceroom/ui-kit/decor-motion';
import { useAppearanceStore } from '@/shared/appearance/appearance.store';
import { t } from '@/shared/i18n';
import { GOAT_CUE_SECONDS } from '@/shared/season/goat-assets';

// The greeting over the lobby at the first opening on 1 January. Mounted only while it is up.
const emit = defineEmits<{ close: [] }>();

const FireGoat = defineAsyncComponent(() => import('@/shared/components/FireGoat.vue'));

const appearance = useAppearanceStore();
const reducedMotion = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
const still = computed(() => reducedMotion || !decorMotionEnabled.value);
const snow = computed(() => !still.value && appearance.festiveDecor);
// Without a sound: the page may be the first thing someone opens in the morning.
const openedAt = performance.now();
const sinceMidnight = () => (performance.now() - openedAt) / 1000 - GOAT_CUE_SECONDS;
</script>

<template>
  <Dialog
    open
    size="full"
    trim="bare"
    layer="raised"
    :closable="false"
    :title="t('С Новым годом')"
    :on-close="() => emit('close')"
  >
    <div class="new-year-greeting">
      <template v-if="snow">
        <Snowfall :count="30" />
        <Fireworks :elapsed="sinceMidnight" />
      </template>
      <span class="new-year-greeting__kicker">{{ t('1 января') }}</span>
      <div class="new-year-greeting__goat">
        <span
          :class="['new-year-greeting__glow', { 'new-year-greeting__glow--still': still }]"
          aria-hidden="true"
          @animationstart="paceDecorMotion"
        ></span>
        <div class="new-year-greeting__drawing"><FireGoat :still="still" /></div>
      </div>
      <div class="new-year-greeting__words">
        <p class="new-year-greeting__title" aria-hidden="true">{{ t('С Новым годом') }}</p>
        <p class="new-year-greeting__text">{{ t('Спасибо, что вы с нами.') }} {{ t('Впереди год Огненной Козы.') }}</p>
      </div>
      <Button class="new-year-greeting__action" variant="primary" data-dialog-initial-focus @click="emit('close')">{{
        t('Перейти к комнатам')
      }}</Button>
      <IconButton
        class="new-year-greeting__close"
        :label="t('Закрыть поздравление')"
        :size="40"
        variant="filled"
        @click="emit('close')"
      >
        <X aria-hidden="true" />
      </IconButton>
    </div>
  </Dialog>
</template>
