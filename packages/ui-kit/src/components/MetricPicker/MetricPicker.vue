<script setup lang="ts" generic="T extends string">
import { RadioGroupItem, RadioGroupRoot } from 'reka-ui';
import { computed, nextTick, useId } from 'vue';
import type { MetricPickerProps } from './types';

const SPARK_WIDTH = 96;
const SPARK_HEIGHT = 28;
const SPARK_PAD = 2;

const props = defineProps<MetricPickerProps<T>>();
const model = defineModel<T>({ required: true });
const uid = useId();

/** The line of a series: each unbroken run is one subpath, a single point is a dot. */
function sparkPath(values: readonly (number | null)[]): string {
  const known = values.filter((value): value is number => value !== null && Number.isFinite(value));
  if (known.length === 0) return '';
  const low = Math.min(...known);
  const span = Math.max(...known) - low;
  const step = values.length > 1 ? SPARK_WIDTH / (values.length - 1) : 0;
  const parts: string[] = [];
  let open = false;
  let lastX = 0;
  let lastY = 0;
  const close = () => {
    if (open && parts.at(-1)?.startsWith('M')) parts.push(`L${(lastX + 0.01).toFixed(2)},${lastY.toFixed(2)}`);
    open = false;
  };
  values.forEach((value, index) => {
    if (value === null || !Number.isFinite(value)) {
      close();
      return;
    }
    const x = values.length > 1 ? step * index : SPARK_WIDTH / 2;
    const y =
      span === 0
        ? SPARK_HEIGHT / 2
        : SPARK_HEIGHT - SPARK_PAD - ((value - low) / span) * (SPARK_HEIGHT - 2 * SPARK_PAD);
    parts.push(`${open ? 'L' : 'M'}${x.toFixed(2)},${y.toFixed(2)}`);
    open = true;
    lastX = x;
    lastY = y;
  });
  close();
  return parts.join('');
}

const items = computed(() =>
  props.options.map((option, index) => ({ ...option, key: `${uid}-${index}`, path: sparkPath(option.spark) }))
);

function choose(next: unknown): void {
  const option = props.options.find((candidate) => candidate.id === next);
  if (option) model.value = option.id;
}

// Reka moves focus on the next tick and can miss the selection after a quick key release, so follow focus here.
async function followFocus(event: KeyboardEvent): Promise<void> {
  if (!event.defaultPrevented || !['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(event.key)) return;
  const group = event.currentTarget;
  if (!(group instanceof HTMLElement)) return;
  await nextTick();
  const focused = group.ownerDocument.activeElement;
  if (
    focused instanceof HTMLButtonElement &&
    focused !== event.target &&
    focused.closest('[role="radiogroup"]') === group
  ) {
    choose(focused.value);
  }
}
</script>

<template>
  <RadioGroupRoot
    class="ui-metric-picker"
    :model-value="model"
    :aria-label="label"
    orientation="vertical"
    @update:model-value="choose"
    @keydown="followFocus"
  >
    <RadioGroupItem
      v-for="item in items"
      :key="item.id"
      class="ui-metric-picker__item"
      :value="item.id"
      :disabled="item.disabled ?? false"
      :aria-labelledby="item.key + '-label'"
      :aria-describedby="item.key + '-value'"
    >
      <span class="ui-metric-picker__text">
        <span :id="item.key + '-label'" class="ui-metric-picker__label">{{ item.label }}</span>
        <span :id="item.key + '-value'" class="ui-metric-picker__figures">
          <span class="ui-metric-picker__value">{{ item.valueText }}</span
          >{{ ' ' }}
          <span v-if="item.changeText" class="ui-metric-picker__change">{{ item.changeText }}</span>
        </span>
      </span>
      <svg
        class="ui-metric-picker__spark"
        :viewBox="`0 0 ${SPARK_WIDTH} ${SPARK_HEIGHT}`"
        preserveAspectRatio="none"
        aria-hidden="true"
        focusable="false"
      >
        <path v-if="item.path" :d="item.path" />
      </svg>
    </RadioGroupItem>
  </RadioGroupRoot>
</template>
