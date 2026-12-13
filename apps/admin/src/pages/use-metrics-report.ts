import { computed, type Ref } from 'vue';
import { MAX_METRICS_DAYS } from '@voiceroom/shared/contracts/metrics';
import { fetchMetrics } from '../api/metrics.ts';
import { previousRange, PRODUCT_PRESETS, type TimeRange } from '../time-range.ts';
import { useAdminResource } from '../use-admin-resource.ts';
import { metricsQuery } from './metric-report.ts';

/** The product metrics report for a range, reloaded when the range changes. */
export function useMetricsReport(range: Ref<TimeRange>, refreshMs?: number) {
  return useAdminResource(
    () => fetchMetrics(metricsQuery(range.value, PRODUCT_PRESETS, Date.now(), MAX_METRICS_DAYS)),
    [range],
    { failureText: 'Не удалось загрузить продуктовые метрики', ...(refreshMs ? { refreshMs } : {}) }
  );
}

/**
 * The same report for the period right before the range, to set beside it. It stays empty when there
 * is no such period («Всё время») or the answer fails: a comparison is an extra, never a reason to fail the page.
 */
export function usePreviousMetricsReport(range: Ref<TimeRange>) {
  const resource = useAdminResource(
    async () => {
      const earlier = previousRange(range.value, PRODUCT_PRESETS, Date.now());
      return earlier
        ? await fetchMetrics(metricsQuery(earlier, PRODUCT_PRESETS, Date.now(), MAX_METRICS_DAYS)).catch(() => null)
        : null;
    },
    [range],
    { failureText: 'Не удалось загрузить прошлый период' }
  );
  return { data: computed(() => (resource.busy.value ? null : resource.data.value)), reload: resource.reload };
}
