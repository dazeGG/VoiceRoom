import type { DesktopAdoptionReport } from '@voiceroom/shared/contracts/desktop-telemetry';
import type { ExplorerMetric } from '../../charts/metric-explorer.ts';
import { formatCount } from '../../format.ts';
import { fullyObserved } from './acquisition-days.ts';

export type Lifecycle = NonNullable<DesktopAdoptionReport['lifecycle']>;
type LifecycleKey = 'firstLaunches' | 'launches' | 'versionUpdates';

const DEFINITIONS: readonly { id: LifecycleKey; label: string; what: string }[] = [
  {
    id: 'firstLaunches',
    label: 'Первые запуски',
    what: 'Установки, которые приложение запустило впервые. Сообщает само приложение, если не выключена анонимная статистика.'
  },
  {
    id: 'launches',
    label: 'Запуски',
    what: 'Запуски основного процесса приложения, как их сообщает само приложение.'
  },
  {
    id: 'versionUpdates',
    label: 'Обновления',
    what: 'Подтверждённые обновления: приложение запустилось на более новой версии, чем прежде.'
  }
];

/**
 * The lifecycle series of the report, with the earlier period beside each only when that period's dates were all
 * observed and as many as these; null when the report has no daily series (an API a release behind).
 */
export function desktopMetrics(lifecycle: Lifecycle, before: DesktopAdoptionReport | null): ExplorerMetric[] | null {
  const days = lifecycle.days;
  if (!days) return null;
  return DEFINITIONS.map(({ id, label, what }) => {
    const current = days.map((day) => day[id]);
    const earlier = before?.lifecycle?.days?.map((day) => day[id]);
    return {
      id,
      label,
      what,
      current,
      previous: fullyObserved(earlier) && earlier.length === current.length ? earlier : undefined,
      mode: 'sum',
      format: formatCount
    };
  });
}
