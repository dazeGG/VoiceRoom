<script setup lang="ts">
import { computed } from 'vue';
import type { ProductStats } from '@voiceroom/shared/contracts/admin';
import type { AcquisitionReport, MetricsReport } from '@voiceroom/shared/contracts/metrics';
import MetricExplorer from '../../charts/MetricExplorer.vue';
import { formatDay } from '../../format.ts';
import type { LoadFailure } from '../../load-failure.ts';
import Notice from '../../Notice.vue';
import { PageSection } from '../../ui';
import { weekMetrics } from './overview-week.ts';

const props = defineProps<{
  /** The Moscow day the server calls today. */
  today: string;
  product: ProductStats | null;
  failure: LoadFailure | null;
  report: MetricsReport | null;
  site: AcquisitionReport | null;
}>();
const emit = defineEmits<{ retry: [] }>();

const week = computed(() =>
  props.product
    ? weekMetrics({ today: props.today, days: props.product.days, report: props.report, site: props.site })
    : null
);
const labels = computed(() => week.value?.keys.map(formatDay) ?? []);
</script>

<template>
  <PageSection title="Неделя" note="7 законченных дней, без сегодняшнего">
    <Notice v-if="failure && !product" :failure="failure" @retry="emit('retry')" />
    <p v-else-if="!week" class="admin-metric-note" aria-busy="true">Загружаем…</p>
    <MetricExplorer
      v-else
      :metrics="week.metrics"
      :labels="labels"
      period="7 дней"
      :legend="{ current: 'эти 7 дней', previous: '7 дней раньше' }"
      label="Показатель недели"
    />
  </PageSection>
</template>
