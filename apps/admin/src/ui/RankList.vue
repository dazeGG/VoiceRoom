<script setup lang="ts">
import { computed } from 'vue';
import { formatCount } from '../format.ts';

export interface RankItem {
  label: string;
  count: number;
  /** The share of the whole, 0 to 1; worked out from the counts when left out. */
  share?: number | undefined;
}

/** A ranking: each row's own background is its bar, as long as its count is against the largest. */
const props = defineProps<{
  items: readonly RankItem[];
  /** The name of the list. */
  label: string;
  /** The title of the counts column: «Визиты». */
  heading?: string | undefined;
  format?: ((count: number) => string) | undefined;
}>();

const percent = new Intl.NumberFormat('ru-RU', { style: 'percent', maximumFractionDigits: 0 });
const rows = computed(() => {
  const largest = Math.max(0, ...props.items.map((item) => item.count));
  const total = props.items.reduce((sum, item) => sum + item.count, 0);
  return props.items.map((item) => {
    const share = item.share ?? (total > 0 ? item.count / total : null);
    return {
      ...item,
      count: (props.format ?? formatCount)(item.count),
      share: share === null ? '' : percent.format(share),
      bar: largest > 0 ? `${String(Math.round((item.count / largest) * 100))}%` : '0%'
    };
  });
});
</script>

<template>
  <div class="admin-rank">
    <p v-if="heading" class="admin-rank__heading" aria-hidden="true">{{ heading }}</p>
    <ul class="admin-rank__list" :aria-label="label">
      <li v-for="row in rows" :key="row.label" class="admin-rank__row" :style="{ '--rank-bar': row.bar }">
        <span class="admin-rank__label">{{ row.label }}</span
        >{{ ' ' }}<span class="admin-rank__count">{{ row.count }}</span
        >{{ ' ' }}<span class="admin-rank__share">{{ row.share }}</span>
      </li>
    </ul>
  </div>
</template>
