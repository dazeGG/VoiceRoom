import type { Ref } from 'vue';
import { MAX_METRICS_DAYS } from '@voiceroom/shared/contracts/metrics';
import { fetchMetrics } from '../api/metrics.ts';
import { PRODUCT_PRESETS, type TimeRange } from '../time-range.ts';
import { useAdminResource } from '../use-admin-resource.ts';
import { metricsQuery } from './metric-report.ts';

/** The product metrics report for a range, reloaded when the range changes. */
export function useMetricsReport(range: Ref<TimeRange>) {
  return useAdminResource(
    () => fetchMetrics(metricsQuery(range.value, PRODUCT_PRESETS, Date.now(), MAX_METRICS_DAYS)),
    [range],
    { failureText: 'Не удалось загрузить продуктовые метрики' }
  );
}
