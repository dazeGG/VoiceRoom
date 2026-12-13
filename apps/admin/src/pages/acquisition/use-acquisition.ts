import { computed, type Ref } from 'vue';
import { MAX_METRICS_DAYS, type AcquisitionReport } from '@voiceroom/shared/contracts/metrics';
import type { DesktopAdoptionReport } from '@voiceroom/shared/contracts/desktop-telemetry';
import { fetchAcquisition, fetchDesktopAdoption } from '../../api/metrics.ts';
import { PRODUCT_PRESETS, previousRange, type TimeRange } from '../../time-range.ts';
import { useAdminResource } from '../../use-admin-resource.ts';
import { metricsQuery } from '../metric-report.ts';

export const REFRESH_MS = 300_000;

/**
 * A report for the range and the same report for the range before it. A failed or missing earlier period only
 * takes the comparison away: `before` is then null, and the report itself is untouched.
 */
function useWithPrevious<T>(range: Ref<TimeRange>, load: (range: TimeRange) => Promise<T>, failureText: string) {
  const current = useAdminResource(() => load(range.value), [range], { failureText, refreshMs: REFRESH_MS });
  const earlier = useAdminResource(
    () => {
      const span = previousRange(range.value, PRODUCT_PRESETS, Date.now());
      return span ? load(span) : Promise.resolve(null);
    },
    [range],
    { failureText }
  );
  const before = computed(() => (earlier.failure.value || earlier.busy.value ? null : earlier.data.value));
  return { ...current, before };
}

const query = (range: TimeRange) => metricsQuery(range, PRODUCT_PRESETS, Date.now(), MAX_METRICS_DAYS);

export function useAcquisition(range: Ref<TimeRange>) {
  return useWithPrevious<AcquisitionReport>(
    range,
    (span) => fetchAcquisition(query(span)),
    'Статистика сайта недоступна'
  );
}

export function useDesktopAdoption(range: Ref<TimeRange>) {
  return useWithPrevious<DesktopAdoptionReport>(
    range,
    (span) => fetchDesktopAdoption(query(span)),
    'Статистика Desktop недоступна'
  );
}
