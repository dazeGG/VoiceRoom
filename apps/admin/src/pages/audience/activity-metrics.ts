// The metrics the activity page lets one pick between, built from the metrics report (people by window)
// and from the product days (accounts, talk, rooms, peaks) on one axis of days.

import type { ProductDay, ProductStats } from '@voiceroom/shared/contracts/admin';
import type { MetricsActivity, MetricsReport } from '@voiceroom/shared/contracts/metrics';
import type { ExplorerMetric } from '../../charts/metric-explorer.ts';
import { formatCount, formatDay, formatHours } from '../../format.ts';
import { hasCoverage } from '../metric-report.ts';
import { comparable, daysBetween, seriesOn, unionOfDays } from '../day-series.ts';

export type ActivityGroupId = 'people' | 'accounts' | 'talk' | 'rooms';
export interface ActivityGroup {
  id: ActivityGroupId;
  label: string;
  metrics: ExplorerMetric[];
  /** The days of the group's chart: the shared axis, or with «Всё время» the part where the group has anything. */
  axis: string[];
  /** The group is made of the metrics report alone, which covers a limited number of days. */
  fromReport: boolean;
}

export const ACTIVITY_GROUP_LABELS: Record<ActivityGroupId, string> = {
  people: 'Люди',
  accounts: 'Аккаунты',
  talk: 'Разговоры',
  rooms: 'Комнаты и онлайн'
};

export interface ActivitySources {
  report: MetricsReport | null;
  previousReport: MetricsReport | null;
  stats: ProductStats | null;
  previousStats: ProductStats | null;
}

/** The days of the chart: those either answer covers. */
export function activityAxis({ report, stats }: Pick<ActivitySources, 'report' | 'stats'>): string[] {
  return unionOfDays(report?.activity.map((row) => row.date) ?? [], stats?.days.map((day) => day.day) ?? []);
}

type Window = 'dau' | 'wau' | 'mau';
const WINDOW_NAMES: Record<Window, string> = { dau: 'за день', wau: 'за 7 дней', mau: 'за 30 дней' };
const WINDOW_MODE = { dau: 'average', wau: 'last', mau: 'last' } as const;

/** What a report says about its own coverage, once, for the metrics that come from it. */
export function reportNote(report: MetricsReport | null): string {
  if (!report) return '';
  const rows = report.activity;
  const partial = rows.some((row) => row.windows.dau.coverage.partial || row.windows.mau.coverage.partial);
  const provisional = rows.at(-1)?.windows.dau.coverage.provisional ?? false;
  return [
    partial ? 'Неполный учёт: часть периода раньше начала записи.' : '',
    provisional ? 'Последний день предварительный.' : ''
  ]
    .filter(Boolean)
    .join(' ');
}

const reportPrevious = (current: MetricsReport, previous: MetricsReport | null) =>
  previous && comparable(current.activity.length, previous.activity.length) ? previous : null;

function peopleMetrics(sources: ActivitySources, axis: readonly string[]): ExplorerMetric[] {
  const { report } = sources;
  if (!report) return [];
  const previous = reportPrevious(report, sources.previousReport);
  const shift = previous ? daysBetween(previous.from, report.from) : 0;
  const note = reportNote(report);
  const build = (
    id: string,
    label: string,
    pick: (row: MetricsActivity) => number | null,
    mode: ExplorerMetric['mode'],
    what: string,
    covered: (row: MetricsActivity) => boolean
  ): ExplorerMetric => {
    const byDay = (source: MetricsReport) => new Map(source.activity.map((row) => [row.date, pick(row)] as const));
    // A period whose first days precede the records is no fair match for this one.
    const fair = previous?.activity.every(covered) ?? false;
    return {
      id,
      label,
      current: seriesOn(axis, byDay(report)),
      previous: previous && fair ? seriesOn(axis, byDay(previous), shift) : undefined,
      mode,
      format: formatCount,
      what: note ? `${what} ${note}` : what
    };
  };
  const out: ExplorerMetric[] = [];
  for (const kind of ['people', 'accounts'] as const) {
    for (const window of ['dau', 'wau', 'mau'] as const) {
      const people = kind === 'people';
      out.push(
        build(
          `${kind}-${window}`,
          `${people ? 'Люди' : 'Аккаунты'} ${WINDOW_NAMES[window]}`,
          (row) => (hasCoverage(row.windows[window].coverage) ? row.windows[window][kind] : null),
          WINDOW_MODE[window],
          `${
            window === 'dau' ? 'Среднее за день.' : 'На последний день периода.'
          } ${people ? 'Аккаунты и гости' : 'Только аккаунты'}, которые что-то сделали, а не просто открыли приложение.`,
          (row) => row.windows[window].coverage.observedFrom !== null && !row.windows[window].coverage.partial
        )
      );
    }
  }
  return out;
}

function connectedMetrics(sources: ActivitySources, axis: readonly string[]): ExplorerMetric[] {
  const { report } = sources;
  if (!report) return [];
  const previous =
    sources.previousReport && comparable(report.connected.length, sources.previousReport.connected.length)
      ? sources.previousReport
      : null;
  const shift = previous ? daysBetween(previous.from, report.from) : 0;
  return (['wau', 'mau'] as const).map((window) => {
    const byDay = (source: MetricsReport) =>
      new Map(
        source.connected.map((row) => [row.date, hasCoverage(row.coverage[window]) ? row[window] : null] as const)
      );
    const fair =
      previous?.connected.every((row) => row.coverage[window].observedFrom !== null && !row.coverage[window].partial) ??
      false;
    return {
      id: `connected-${window}`,
      label: `Заходили ${WINDOW_NAMES[window]}`,
      current: seriesOn(axis, byDay(report)),
      previous: previous && fair ? seriesOn(axis, byDay(previous), shift) : undefined,
      mode: 'last',
      format: formatCount,
      what: `Аккаунты, у которых было соединение с приложением ${WINDOW_NAMES[window]}, на последний день периода.`
    } satisfies ExplorerMetric;
  });
}

interface StatsSpec {
  id: string;
  label: string;
  group: ActivityGroupId;
  pick: (day: ProductDay) => number;
  /** Recorded only since the tracking began: the days before it are not zero, they are unknown. */
  tracked: boolean;
  mode: ExplorerMetric['mode'];
  format?: (value: number) => string;
  what: string;
}

const STATS: readonly StatsSpec[] = [
  {
    id: 'registrations',
    label: 'Регистрации',
    group: 'accounts',
    pick: (day) => day.newAccounts,
    tracked: false,
    mode: 'sum',
    what: 'Новые аккаунты за период.'
  },
  {
    id: 'active',
    label: 'Активные аккаунты',
    group: 'accounts',
    pick: (day) => day.activeAccounts,
    tracked: true,
    mode: 'average',
    what: 'В среднем за день. Один аккаунт за день может зайти с нескольких клиентов.'
  },
  {
    id: 'desktop',
    label: 'Из них в приложении',
    group: 'accounts',
    pick: (day) => day.desktopApp,
    tracked: true,
    mode: 'average',
    what: 'Аккаунты, заходившие в приложение, в среднем за день.'
  },
  {
    id: 'browser',
    label: 'Из них в браузере',
    group: 'accounts',
    pick: (day) => day.browser,
    tracked: true,
    mode: 'average',
    what: 'Аккаунты, заходившие из браузера, в среднем за день.'
  },
  {
    id: 'mobile',
    label: 'Из них с телефона',
    group: 'accounts',
    pick: (day) => day.mobile,
    tracked: true,
    mode: 'average',
    what: 'Аккаунты, заходившие с телефона, в среднем за день.'
  },
  {
    id: 'voice-account-hours',
    label: 'Часы в войсе: аккаунты',
    group: 'talk',
    pick: (day) => day.voiceAccountHours,
    tracked: true,
    mode: 'sum',
    format: formatHours,
    what: 'Заход относится к дню, в который начался.'
  },
  {
    id: 'voice-guest-hours',
    label: 'Часы в войсе: гости',
    group: 'talk',
    pick: (day) => day.voiceGuestHours,
    tracked: true,
    mode: 'sum',
    format: formatHours,
    what: 'Заход относится к дню, в который начался.'
  },
  {
    id: 'voice-joins',
    label: 'Заходы в войс',
    group: 'talk',
    pick: (day) => day.voiceJoins,
    tracked: true,
    mode: 'sum',
    what: 'Сколько раз заходили в голосовую комнату.'
  },
  {
    id: 'voice-accounts',
    label: 'Аккаунтов в войсе',
    group: 'talk',
    pick: (day) => day.voiceAccounts,
    tracked: true,
    mode: 'average',
    what: 'Сколько разных аккаунтов зашло в войс, в среднем за день.'
  },
  {
    id: 'room-messages',
    label: 'Сообщения в комнатах',
    group: 'talk',
    pick: (day) => day.roomMessages,
    tracked: false,
    mode: 'sum',
    what: 'Включая удалённые позже. Гости пишут без аккаунта.'
  },
  {
    id: 'direct-messages',
    label: 'Сообщения в личке',
    group: 'talk',
    pick: (day) => day.directMessages,
    tracked: false,
    mode: 'sum',
    what: 'Включая удалённые позже.'
  },
  {
    id: 'static-rooms',
    label: 'Постоянные комнаты',
    group: 'rooms',
    pick: (day) => day.staticRoomsCreated,
    tracked: false,
    mode: 'sum',
    what: 'Сколько постоянных комнат создали за период.'
  },
  {
    id: 'temporary-rooms',
    label: 'Временные комнаты',
    group: 'rooms',
    pick: (day) => day.temporaryRoomsCreated,
    tracked: false,
    mode: 'sum',
    what: 'Сколько временных комнат создали за период.'
  },
  {
    id: 'peak-accounts',
    label: 'Пик аккаунтов онлайн',
    group: 'rooms',
    pick: (day) => day.peakOnline,
    tracked: true,
    mode: 'average',
    what: 'Наибольшее число аккаунтов одновременно за день по замерам каждые 15 минут; в среднем за день.'
  },
  {
    id: 'peak-guests',
    label: 'Пик гостей онлайн',
    group: 'rooms',
    pick: (day) => day.peakGuests,
    tracked: true,
    mode: 'average',
    what: 'Наибольшее число гостей одновременно за день по замерам каждые 15 минут; в среднем за день.'
  },
  {
    id: 'peak-voice',
    label: 'Пик в войсе',
    group: 'rooms',
    pick: (day) => day.peakVoicePeers,
    tracked: true,
    mode: 'average',
    what: 'Наибольшее число людей в войсе одновременно за день по замерам каждые 15 минут; в среднем за день.'
  }
];

/** The running total of accounts, from the count before the range. */
function totalAccounts(stats: ProductStats): Map<string, number> {
  const totals = new Map<string, number>();
  let running = stats.accountsBefore;
  for (const day of stats.days) {
    running += day.newAccounts;
    totals.set(day.day, running);
  }
  return totals;
}

function statsMetrics(sources: ActivitySources, axis: readonly string[], trackingNote: string) {
  const { stats } = sources;
  const out = new Map<ActivityGroupId, ExplorerMetric[]>();
  if (!stats) return out;
  const previous =
    sources.previousStats && comparable(stats.days.length, sources.previousStats.days.length)
      ? sources.previousStats
      : null;
  const shift = previous ? daysBetween(previous.from, stats.from) : 0;
  // What is recorded only since the tracking began has no fair earlier period before that day.
  const tracked = previous !== null && previous.from >= stats.trackingSince;
  const add = (group: ActivityGroupId, metric: ExplorerMetric) => out.set(group, [...(out.get(group) ?? []), metric]);
  const known = (source: ProductStats, spec: StatsSpec) =>
    new Map(
      source.days.map(
        (day) => [day.day, spec.tracked && day.day < source.trackingSince ? null : spec.pick(day)] as const
      )
    );
  for (const spec of STATS) {
    const fair = previous !== null && (!spec.tracked || tracked);
    add(spec.group, {
      id: spec.id,
      label: spec.label,
      current: seriesOn(axis, known(stats, spec)),
      previous: previous && fair ? seriesOn(axis, known(previous, spec), shift) : undefined,
      mode: spec.mode,
      format: spec.format ?? formatCount,
      what: spec.tracked && trackingNote ? `${spec.what} ${trackingNote}` : spec.what
    });
    if (spec.id === 'registrations') {
      add('accounts', {
        id: 'total-accounts',
        label: 'Всего аккаунтов',
        current: seriesOn(axis, totalAccounts(stats)),
        previous: previous ? seriesOn(axis, totalAccounts(previous), shift) : undefined,
        mode: 'last',
        format: formatCount,
        what: 'Нарастающим итогом, включая позже удалённые.'
      });
    }
  }
  return out;
}

const GROUP_ORDER: readonly ActivityGroupId[] = ['people', 'accounts', 'talk', 'rooms'];

/**
 * The metrics on the days from the first one that any of them measured. A report that is cut to its cap on
 * «Всё время» would otherwise sit under an axis that is mostly empty.
 */
function fromFirstMeasured(metrics: ExplorerMetric[], axis: string[]): { metrics: ExplorerMetric[]; axis: string[] } {
  const first = axis.findIndex((_, index) => metrics.some((metric) => metric.current[index] != null));
  if (first <= 0) return { metrics, axis };
  const cut = <T>(values: readonly T[] | undefined) => values?.slice(first);
  return {
    axis: axis.slice(first),
    metrics: metrics.map((metric) => ({
      ...metric,
      current: cut(metric.current) ?? [],
      previous: cut(metric.previous)
    }))
  };
}

/** The groups of metrics, without the empty ones; `allTime` trims each one's axis to where it has data. */
export function activityGroups(
  sources: ActivitySources,
  trackingNote: string,
  { allTime = false }: { allTime?: boolean } = {}
): ActivityGroup[] {
  const axis = activityAxis(sources);
  const fromStats = statsMetrics(sources, axis, trackingNote);
  const groups: Record<ActivityGroupId, ExplorerMetric[]> = {
    people: peopleMetrics(sources, axis),
    accounts: [...(fromStats.get('accounts') ?? []), ...connectedMetrics(sources, axis)],
    talk: fromStats.get('talk') ?? [],
    rooms: fromStats.get('rooms') ?? []
  };
  return GROUP_ORDER.map((id) => {
    const shown = allTime ? fromFirstMeasured(groups[id], axis) : { metrics: groups[id], axis };
    return { id, label: ACTIVITY_GROUP_LABELS[id], ...shown, fromReport: id === 'people' };
  }).filter((group) => group.metrics.length > 0);
}

export const activityLabels = (axis: readonly string[]): string[] => axis.map(formatDay);
