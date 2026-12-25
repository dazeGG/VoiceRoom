<script setup lang="ts">
import { Clock } from '@lucide/vue';
import { t } from '@/shared/i18n';
import { useMidnightStore } from './midnight.store';

// «До Нового года» on 31 December. `role="timer"` is not read out as it ticks.
defineProps<{ variant: 'topbar' | 'pill' }>();
const midnight = useMidnightStore();
</script>

<template>
  <div
    v-if="midnight.countdown"
    :class="['new-year-timer', `new-year-timer--${variant}`]"
    role="timer"
    aria-live="off"
    :aria-label="t('До Нового года')"
  >
    <Clock class="new-year-timer__icon" :size="16" aria-hidden="true" />
    <span class="new-year-timer__label">{{ t('До Нового года') }}</span>
    <span class="new-year-timer__value">{{ midnight.countdown }}</span>
  </div>
</template>
