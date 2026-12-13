import { computed, type Ref } from 'vue';
import { fetchProductStats } from '../../api/admin.ts';
import { formatDay } from '../../format.ts';
import { PRODUCT_PRESETS, productQuery, type TimeRange } from '../../time-range.ts';
import { useAdminResource } from '../../use-admin-resource.ts';

/** The product days for a range, with the span the server resolved it to and the note on when counting began. */
export function useProductStats(range: Ref<TimeRange>) {
  const resource = useAdminResource(
    () => fetchProductStats(productQuery(range.value, PRODUCT_PRESETS, Date.now())),
    [range],
    { failureText: 'Не удалось загрузить статистику' }
  );
  const resolved = computed(() => {
    const answer = resource.data.value;
    return answer ? { from: Date.parse(`${answer.from}T12:00`), to: Date.parse(`${answer.to}T12:00`) } : null;
  });
  const trackingNote = computed(() => {
    const since = resource.data.value?.trackingSince;
    return since ? `Учёт идёт с ${formatDay(since)}.${since.slice(0, 4)}.` : '';
  });
  return { ...resource, resolved, trackingNote };
}
