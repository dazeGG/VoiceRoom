<script setup lang="ts">
import { computed } from 'vue';
import TimeChart from '../../charts/TimeChart.vue';
import { formatDay } from '../../format.ts';
import { usePeriod } from '../../frame.ts';
import Notice from '../../Notice.vue';
import { PRODUCT_PRESETS } from '../../time-range.ts';
import ProductActivity from '../product/ProductActivity.vue';
import { useMetricsReport } from '../use-metrics-report.ts';
import { productCharts } from './product-charts.ts';
import { useProductStats } from './use-product-stats.ts';

const range = usePeriod({
  section: 'audience',
  presets: PRODUCT_PRESETS,
  resolved: () => resolved.value
});
const { data: stats, failure, busy, reload, resolved, trackingNote } = useProductStats(range);
const { data: report, failure: reportFailure, reload: reloadReport } = useMetricsReport(range);
const labels = computed(() => stats.value?.days.map((day) => formatDay(day.day)) ?? []);
const charts = computed(() => (stats.value ? productCharts(stats.value, trackingNote.value) : []));
</script>

<template>
  <span v-if="busy && stats" class="admin-metric-note">Обновляем…</span>
  <Notice v-if="reportFailure && !report" :failure="reportFailure" @retry="reloadReport" />
  <template v-else-if="report">
    <p class="admin-metric-note">{{ report.from }} — {{ report.to }} · МСК</p>
    <ProductActivity :report="report" />
  </template>
  <p v-else aria-busy="true" class="admin-metric-note">Загружаем метрики…</p>
  <Notice v-if="failure && !stats" :failure="failure" @retry="reload" />
  <p v-else-if="!stats" class="admin-metric-note" aria-busy="true">Загружаем…</p>
  <div v-else class="admin-metric-grid">
    <TimeChart v-for="chart in charts" :key="chart.title" :labels="labels" v-bind="chart" />
  </div>
</template>
