<script setup lang="ts">
import { Progress } from '@voiceroom/ui-kit/components';

/**
 * A named level on a neutral track: «Диск» 62%, with its value in words on the right. Amber or red only past a
 * threshold. With no reading there is no track at all, just the label and the words, never a meter that animates.
 */
defineProps<{
  label: string;
  /** 0 to 100; null when there is no reading. */
  percent: number | null;
  /** The value in words, as «74 из 120 ГБ»; the percent when left out. */
  valueText?: string | undefined;
  error?: boolean | undefined;
  /** A level that is high but still works. */
  warning?: boolean | undefined;
}>();
</script>

<template>
  <div class="admin-meter">
    <div class="admin-meter__head" :aria-hidden="percent === null ? undefined : true">
      <span>{{ label }}</span>
      <span class="admin-meter__value">{{
        valueText ?? (percent === null ? 'Нет данных' : String(Math.round(percent)) + '%')
      }}</span>
    </div>
    <Progress
      v-if="percent !== null"
      :label="label"
      tone="neutral"
      hide-label
      hide-percent
      :value="percent"
      :error="error ?? false"
      :warning="warning ?? false"
    />
  </div>
</template>
