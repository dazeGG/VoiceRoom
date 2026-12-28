<script setup lang="ts">
// One comparison of the window: what a person has now beside VoiceRoom R. The
// number and its bar run together to what will be; readers get the final one.
import { Progress } from '@voiceroom/ui-kit/components';
import { computed } from 'vue';
import { formatNumber, t } from '@/shared/i18n';
import { useTween } from './use-tween';

const props = defineProps<{
  gain: string;
  /** The footnote the claim points at. */
  mark: string;
  label: string;
  now: { text: string; value: number; share: number };
  after: { value: number; share: number; decimals?: number; text: (value: string) => string };
  delayMs: number;
}>();

const { progress } = useTween(props.delayMs, 1100);
const between = (from: number, to: number) => from + (to - from) * progress.value;
const said = (value: number) => {
  const step = 10 ** (props.after.decimals ?? 0);
  return props.after.text(formatNumber(Math.round(value * step) / step));
};
const running = computed(() => said(between(props.now.value, props.after.value)));
const share = computed(() => between(props.now.share, props.after.share));
</script>

<template>
  <li class="r-number">
    <strong class="r-number__gain"
      >{{ gain }}<sup>{{ mark }}</sup></strong
    >
    <span class="r-number__label">{{ label }}</span>
    <div class="r-number__row">
      <span>{{ t('Сейчас') }}</span>
      <b>{{ now.text }}</b>
      <span class="r-number__bar">
        <Progress label="" variant="meter" size="lg" tone="strong" :value="now.share" />
      </span>
    </div>
    <div class="r-number__row r-number__row--r">
      <span>R</span>
      <b>
        <span aria-hidden="true">{{ running }}</span>
        <span class="r-sr">{{ said(after.value) }}</span>
      </b>
      <span class="r-number__bar">
        <Progress label="" variant="meter" size="lg" tone="beta" :value="share" />
      </span>
    </div>
  </li>
</template>
