<script setup lang="ts">
import { MAX_METRICS_DAYS } from '@voiceroom/shared/contracts/metrics';
import { fetchMetrics } from '../../api/metrics.ts';
import { PRODUCT_PRESETS, type TimeRange } from '../../time-range.ts';
import { Button, Callout, Panel } from '../../ui';
import { useAdminResource } from '../../use-admin-resource.ts';
import { metricsQuery } from '../metric-report.ts';
import ProductActivity from './ProductActivity.vue';
import ProductConversion from './ProductConversion.vue';
import ProductRetention from './ProductRetention.vue';

const props = defineProps<{ range: TimeRange }>();
const {
  data: report,
  failure,
  busy,
  reload
} = useAdminResource(
  () => fetchMetrics(metricsQuery(props.range, PRODUCT_PRESETS, Date.now(), MAX_METRICS_DAYS)),
  [() => props.range],
  { failureText: 'Не удалось загрузить продуктовые метрики' }
);
</script>

<template>
  <Callout v-if="failure" tone="warning">
    Не удалось загрузить продуктовые метрики
    <Button size="sm" variant="plain" @click="reload">Повторить загрузку метрик</Button>
  </Callout>
  <p v-else-if="busy" aria-busy="true" class="admin-metric-note">Загружаем метрики…</p>
  <template v-else-if="report">
    <p class="admin-metric-note">{{ report.from }} — {{ report.to }} · МСК</p>
    <ProductActivity :report="report" />
    <ProductRetention :weeks="report.retention" />
    <ProductConversion :weeks="report.conversion" />
    <Panel title="Качество связи">
      <div class="admin-metric-toolbar">
        <Button href="/calls" variant="outline" size="sm">Потери, джиттер и задержка в звонках</Button>
        <Button href="/feedback" variant="outline" size="sm">Отзывы о звонках</Button>
      </div>
    </Panel>
    <Panel title="Привлечение и приложение">
      <p class="admin-metric-note">Данные о посещениях сайта и установках приложения пока недоступны.</p>
    </Panel>
  </template>
</template>
