<script setup lang="ts">
import { Progress } from '@voiceroom/ui-kit/components';

/** A named level on a track: «Диск» 62%, with its value in words on the right. */
defineProps<{
  label: string;
  /** 0 to 100; null when there is no reading. */
  percent: number | null;
  /** The value in words, as «74 из 120 ГБ»; the percent when left out. */
  valueText?: string | undefined;
  error?: boolean | undefined;
}>();
</script>

<template>
  <div class="admin-meter">
    <div class="admin-meter__head" aria-hidden="true">
      <span>{{ label }}</span>
      <span class="admin-meter__value">{{
        valueText ?? (percent === null ? 'Нет данных' : String(Math.round(percent)) + '%')
      }}</span>
    </div>
    <Progress :label="label" hide-label hide-percent :value="percent" :error="error ?? false" />
  </div>
</template>
