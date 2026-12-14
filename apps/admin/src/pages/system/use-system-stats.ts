import type { Ref } from 'vue';
import type { SystemStats } from '@voiceroom/shared/contracts/admin';
import { fetchSystemStats } from '../../api/admin.ts';
import { previousRange, SYSTEM_PRESETS, systemQuery, type TimeRange } from '../../time-range.ts';
import { useAdminResource } from '../../use-admin-resource.ts';

/** The minutes of a range, and of the equally long range right before it when the server kept them. */
export interface SystemAnswers {
  current: SystemStats;
  /** Null when there is no range before this one or it could not be read. */
  before: { stats: SystemStats; requestedFrom: number; requestedTo: number } | null;
  /** How far the range before lies behind this one, in milliseconds. */
  shiftMs: number;
}

export function useSystemStats(range: Ref<TimeRange>) {
  return useAdminResource(
    async (): Promise<SystemAnswers> => {
      const now = Date.now();
      const query = systemQuery(range.value, SYSTEM_PRESETS, now);
      const earlier = previousRange(range.value, SYSTEM_PRESETS, now);
      const beforeQuery = earlier ? systemQuery(earlier, SYSTEM_PRESETS, now) : null;
      const [current, before] = await Promise.all([
        fetchSystemStats(query),
        // The comparison is an extra: a failed read of it does not fail the page.
        beforeQuery ? fetchSystemStats(beforeQuery).catch(() => null) : Promise.resolve(null)
      ]);
      return {
        current,
        before:
          before && beforeQuery
            ? { stats: before, requestedFrom: Number(beforeQuery.from), requestedTo: Number(beforeQuery.to) }
            : null,
        shiftMs: beforeQuery ? Number(query.from) - Number(beforeQuery.from) : 0
      };
    },
    [range],
    { failureText: 'Не удалось загрузить данные сервера' }
  );
}
