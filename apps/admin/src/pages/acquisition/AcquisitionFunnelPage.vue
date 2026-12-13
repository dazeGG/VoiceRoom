<script setup lang="ts">
import Notice from '../../Notice.vue';
import { PRODUCT_PRESETS } from '../../time-range.ts';
import { usePeriod } from '../../frame.ts';
import ProductConversion from '../product/ProductConversion.vue';
import { useMetricsReport } from '../use-metrics-report.ts';

const range = usePeriod({ section: 'acquisition', presets: PRODUCT_PRESETS });
const { data: report, failure, reload } = useMetricsReport(range);
</script>

<template>
  <Notice v-if="failure && !report" :failure="failure" @retry="reload" />
  <p v-else-if="!report" aria-busy="true" class="admin-metric-note">Загружаем метрики…</p>
  <template v-else>
    <p class="admin-metric-note">{{ report.from }} — {{ report.to }} · МСК</p>
    <ProductConversion :weeks="report.conversion" />
  </template>
</template>
