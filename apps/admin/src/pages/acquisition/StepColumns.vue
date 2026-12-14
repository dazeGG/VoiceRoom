<script setup lang="ts">
import { computed } from 'vue';
import { formatCount, formatShare } from '../../format.ts';

export interface Step {
  label: string;
  count: number;
}

/**
 * Steps side by side, each a column as tall as its count is against the first step's (the rest in neutral fill, the
 * last in the accent), with the count and its share of the first below. On a phone the columns become rows.
 * Nothing divides by zero: with no first count the columns are empty and the shares are left out.
 */
const props = defineProps<{ steps: readonly Step[]; label: string }>();

const columns = computed(() => {
  const first = props.steps[0]?.count ?? 0;
  return props.steps.map((step, index) => {
    const share = first > 0 ? step.count / first : null;
    return {
      ...step,
      count: formatCount(step.count),
      share: index > 0 && share !== null ? formatShare(share) : '',
      fill: `${String(share === null ? 0 : Math.round(Math.min(1, share) * 1000) / 10)}%`,
      last: index === props.steps.length - 1 && index > 0
    };
  });
});
</script>

<template>
  <ol class="admin-steps" :aria-label="label">
    <li
      v-for="column in columns"
      :key="column.label"
      class="admin-steps__step"
      :class="{ 'admin-steps__step--last': column.last }"
      :style="{ '--step-fill': column.fill }"
    >
      <span class="admin-steps__bar" aria-hidden="true"><span class="admin-steps__fill" /></span>{{ ' '
      }}<span class="admin-steps__figure">
        <span class="admin-steps__count">{{ column.count }}</span
        >{{ ' ' }}<span v-if="column.share" class="admin-steps__share">{{ column.share }}</span> </span
      >{{ ' ' }}<span class="admin-steps__label">{{ column.label }}</span>
    </li>
  </ol>
</template>
