<script setup lang="ts">
import Notice from '../../Notice.vue';
import { PRODUCT_PRESETS } from '../../time-range.ts';
import { usePeriod } from '../../frame.ts';
import ProductQuality from '../product/ProductQuality.vue';
import { useMetricsReport } from '../use-metrics-report.ts';

const range = usePeriod({ section: 'quality', presets: PRODUCT_PRESETS });
const { data: report, failure, reload } = useMetricsReport(range);
</script>

<template>
  <Notice v-if="failure && !report" :failure="failure" @retry="reload" />
  <p v-else-if="!report" aria-busy="true" class="admin-metric-note">Загружаем метрики…</p>
  <ProductQuality v-else :days="report.quality ?? []" />
</template>
