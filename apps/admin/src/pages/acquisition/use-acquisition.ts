import { computed, type Ref } from 'vue';
import { MAX_METRICS_DAYS, type AcquisitionReport } from '@voiceroom/shared/contracts/metrics';
import type { DesktopAdoptionReport } from '@voiceroom/shared/contracts/desktop-telemetry';
import { fetchAcquisition, fetchDesktopAdoption, fetchRoomCreation } from '../../api/metrics.ts';
import { PRODUCT_PRESETS, type DayQuery, type TimeRange } from '../../time-range.ts';
import { useAdminResource } from '../../use-admin-resource.ts';
import { metricsQuery, previousMetricsQuery } from '../metric-report.ts';

export const REFRESH_MS = 300_000;

const query = (range: TimeRange): DayQuery => metricsQuery(range, PRODUCT_PRESETS, Date.now(), MAX_METRICS_DAYS);

/**
 * A report for the range and the same report for the range before it. A failed or missing earlier period only
 * takes the comparison away: `before` is then null, and the report itself is untouched.
 */
function useWithPrevious<T>(range: Ref<TimeRange>, load: (days: DayQuery) => Promise<T>, failureText: string) {
  const current = useAdminResource(() => load(query(range.value)), [range], { failureText, refreshMs: REFRESH_MS });
  const earlier = useAdminResource(
    () => {
      const span = previousMetricsQuery(range.value, PRODUCT_PRESETS, Date.now(), MAX_METRICS_DAYS);
      return span ? load(span) : Promise.resolve(null);
    },
    [range],
    { failureText }
  );
  const before = computed(() => (earlier.failure.value || earlier.busy.value ? null : earlier.data.value));
  return { ...current, before };
}

export function useAcquisition(range: Ref<TimeRange>) {
  return useWithPrevious<AcquisitionReport>(range, (days) => fetchAcquisition(days), 'Статистика сайта недоступна');
}

export function useDesktopAdoption(range: Ref<TimeRange>) {
  return useWithPrevious<DesktopAdoptionReport>(
    range,
    (days) => fetchDesktopAdoption(days),
    'Статистика Desktop недоступна'
  );
}

export function useRoomCreation(range: Ref<TimeRange>) {
  return useAdminResource(() => fetchRoomCreation(query(range.value)), [range], {
    failureText: 'Не удалось загрузить статистику создания комнат',
    refreshMs: REFRESH_MS
  });
}
