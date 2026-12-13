import { computed, type Ref } from 'vue';
import { fetchProductStats } from '../../api/admin.ts';
import { formatDay } from '../../format.ts';
import { previousRange, PRODUCT_PRESETS, productQuery, type TimeRange } from '../../time-range.ts';
import { useAdminResource } from '../../use-admin-resource.ts';

export const REFRESH_MS = 300_000;

/** The product days for a range, with the span the server resolved it to and the note on when counting began. */
export function useProductStats(range: Ref<TimeRange>) {
  const resource = useAdminResource(
    () => fetchProductStats(productQuery(range.value, PRODUCT_PRESETS, Date.now())),
    [range],
    { failureText: 'Не удалось загрузить статистику', refreshMs: REFRESH_MS }
  );
  // The period before, to set beside it; empty when there is none or it cannot be read.
  const earlier = useAdminResource(
    async () => {
      const before = previousRange(range.value, PRODUCT_PRESETS, Date.now());
      return before
        ? await fetchProductStats(productQuery(before, PRODUCT_PRESETS, Date.now())).catch(() => null)
        : null;
    },
    [range],
    { failureText: 'Не удалось загрузить прошлый период' }
  );
  const resolved = computed(() => {
    const answer = resource.data.value;
    return answer ? { from: Date.parse(`${answer.from}T12:00`), to: Date.parse(`${answer.to}T12:00`) } : null;
  });
  const trackingNote = computed(() => {
    const since = resource.data.value?.trackingSince;
    return since ? `Учёт идёт с ${formatDay(since)}.${since.slice(0, 4)}.` : '';
  });
  const previous = computed(() => (earlier.busy.value ? null : earlier.data.value));
  return { ...resource, resolved, trackingNote, previous };
}
