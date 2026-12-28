<script setup lang="ts">
// One column of the comparison: the gain in big figures and «Сейчас» beside
// «VoiceRoom R». The moving figures are decoration; readers get the final ones.
import { Progress } from '@voiceroom/ui-kit/components';
import type { Component } from 'vue';
import { t } from '@/shared/i18n';

defineProps<{
  icon: Component;
  gain: { shown: string; final: string; label: string };
  now: string;
  after: { shown: string; final: string; share: number };
  note?: string;
}>();
</script>

<template>
  <div class="r-metric">
    <span class="r-chip" aria-hidden="true"><component :is="icon" /></span>
    <p class="r-metric__gain">
      <span aria-hidden="true">{{ gain.shown }}</span>
      <span class="r-sr">{{ gain.final }}</span>
    </p>
    <p class="r-metric__label">{{ gain.label }}</p>
    <div class="r-metric__row">
      <span>{{ t('Сейчас') }}</span>
      <strong>{{ now }}</strong>
      <span class="r-metric__bar">
        <Progress label="" variant="meter" size="lg" tone="strong" :value="100" />
      </span>
    </div>
    <div class="r-metric__row r-metric__row--r">
      <span>VoiceRoom R</span>
      <strong>
        <span aria-hidden="true">{{ after.shown }}</span>
        <span class="r-sr">{{ after.final }}</span>
      </strong>
      <span class="r-metric__bar">
        <Progress label="" variant="meter" size="lg" tone="beta" :value="after.share" />
      </span>
    </div>
    <p v-if="note" class="r-fine">{{ note }}</p>
  </div>
</template>
