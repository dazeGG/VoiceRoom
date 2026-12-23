// What the connection page shows of the daily quality: the metrics to pick between, the connection
// groups to narrow them to, and the rows of the table by day.

import type {
  MetricsQualityDay,
  QUALITY_SIGNALS,
  QualityBreakdown,
  QualityTotals
} from '@voiceroom/shared/contracts/metrics';
import type { ExplorerMetric } from '../../charts/metric-explorer.ts';
import { formatMs } from '../../format.ts';
import { comparable, daysBetween, seriesOn } from '../day-series.ts';
import { GROUP_LABELS } from '../metric-report.ts';

export type QualityMetricId = 'good' | (typeof QUALITY_SIGNALS)[number];
export const ALL_CONNECTIONS = 'all';

const oneDecimal = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 1 });
const twoDecimals = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 });
const percent = (value: number) => `${twoDecimals.format(value)}%`;
const share = (value: number) => `${oneDecimal.format(value)}%`;

const clients = {
  desktop_app: 'Приложение',
  desktop_rust: 'VoiceRoom R',
  browser: 'Браузер',
  mobile: 'Телефон',
  unknown: 'Клиент неизвестен'
};
const regions = { spb: 'Санкт-Петербург', moscow: 'Москва', unknown: 'Регион неизвестен' };
const rooms = { ...GROUP_LABELS, call: 'Личные звонки', meet: 'Встречи' };
export const CLIENT_NAMES = clients;
export const REGION_NAMES = regions;

export const groupKey = ({ client, region, roomKind }: QualityBreakdown) => [client, region, roomKind].join('/');
export const groupName = ({ client, region, roomKind }: QualityBreakdown) =>
  [clients[client], regions[region], rooms[roomKind]].join(' · ');

/** The totals of a day for the chosen group of connections; none when the group had no stays that day. */
export function totalsOf(day: MetricsQualityDay, group: string): QualityTotals | undefined {
  return group === ALL_CONNECTIONS ? day.totals : day.breakdowns.find((item) => groupKey(item) === group);
}

/** Every group seen in any of the days, with «Все подключения» first. */
export function groupOptions(days: readonly MetricsQualityDay[]): { value: string; label: string }[] {
  const groups = new Map<string, string>([[ALL_CONNECTIONS, 'Все подключения']]);
  for (const day of days) for (const item of day.breakdowns) groups.set(groupKey(item), groupName(item));
  return [...groups].map(([value, label]) => ({ value, label }));
}

interface Spec {
  id: QualityMetricId;
  label: string;
  format: (value: number) => string;
  what: string;
}

export const QUALITY_METRICS: readonly Spec[] = [
  {
    id: 'good',
    label: 'Хорошая связь',
    format: share,
    what: 'Доля минутных оценок «хорошо», в среднем по дням.'
  },
  {
    id: 'rttMs',
    label: 'Задержка сети',
    format: formatMs,
    what: 'Время туда и обратно: медиана за день, в среднем по дням.'
  },
  {
    id: 'uplinkLossPct',
    label: 'Потери',
    format: percent,
    what: 'Доля потерянных пакетов от клиента: медиана за день, в среднем по дням.'
  },
  {
    id: 'jitterBufferMs',
    label: 'Джиттер-буфер',
    format: formatMs,
    what: 'Сколько звук ждёт в буфере: медиана за день, в среднем по дням.'
  },
  {
    id: 'concealedPct',
    label: 'Восстановленная речь',
    format: percent,
    what: 'Доля речи, которую пришлось достроить: медиана за день, в среднем по дням.'
  },
  {
    id: 'gapsPerMin',
    label: 'Разрывы речи',
    format: (value) => twoDecimals.format(value),
    what: 'Разрывы на минуту речи: медиана за день, в среднем по дням.'
  }
];

const goodShare = (totals: QualityTotals | undefined) =>
  totals && totals.polls.count > 0 ? (100 * totals.polls.good) / totals.polls.count : null;

/** The value of the metric for a day. For «good» it is a share, for a signal the median of the day. */
export function valueOf(id: QualityMetricId, totals: QualityTotals | undefined): number | null {
  if (id === 'good') return goodShare(totals);
  return totals?.signals[id].median ?? null;
}

/** An earlier period is a fair match only where every one of its days was recorded in full. */
const recorded = (days: readonly MetricsQualityDay[]) =>
  days.every((day) => day.coverage.observedFrom !== null && !day.coverage.partial);

export interface QualityView {
  metrics: ExplorerMetric[];
  axis: string[];
}

export function qualityMetrics(
  days: readonly MetricsQualityDay[],
  earlier: readonly MetricsQualityDay[] | null,
  group: string
): QualityView {
  const axis = days.map((day) => day.date);
  const previous = earlier && comparable(days.length, earlier.length) && recorded(earlier) ? earlier : null;
  const first = days[0]?.date;
  const earlierFirst = previous?.[0]?.date;
  const shift = first && earlierFirst ? daysBetween(earlierFirst, first) : 0;
  const byDay = (source: readonly MetricsQualityDay[], id: QualityMetricId) =>
    new Map(source.map((day) => [day.date, valueOf(id, totalsOf(day, group))] as const));
  const metrics = QUALITY_METRICS.map((spec): ExplorerMetric => {
    const current = seriesOn(axis, byDay(days, spec.id));
    const before = previous ? seriesOn(axis, byDay(previous, spec.id), shift) : undefined;
    const values = [...current, ...(before ?? [])].filter((value): value is number => value !== null);
    // The share of good minutes sits near the top: the axis starts at 80% only when no day falls below it.
    const zoomed = spec.id === 'good' && values.length > 0 && values.every((value) => value >= 80);
    return {
      id: spec.id,
      label: spec.label,
      current,
      previous: before,
      mode: 'average',
      format: spec.format,
      ...(spec.id === 'good' ? { changeUnit: 'points' as const, top: 100, ...(zoomed ? { floor: 80 } : {}) } : {}),
      what: zoomed ? `${spec.what} Шкала начинается с 80%.` : spec.what
    };
  });
  return { metrics, axis };
}

export interface BreakdownRow {
  key: string;
  name: string;
  stays: number;
  hours: number;
  /** Shares of the minute polls, in percent; null when there were none. */
  bad: number | null;
  unstable: number | null;
}

/**
 * The days summed by client or by region. Only what adds up honestly: stays, voice minutes and the
 * counts of polls. A median is not averaged across groups, so no signal is shown here.
 */
export function breakdownRows(days: readonly MetricsQualityDay[], by: 'client' | 'region'): BreakdownRow[] {
  const names: Record<string, string> = by === 'client' ? clients : regions;
  const sums = new Map<string, { stays: number; minutes: number; polls: number; bad: number; unstable: number }>();
  for (const day of days) {
    for (const item of day.breakdowns) {
      const key = item[by];
      const sum = sums.get(key) ?? { stays: 0, minutes: 0, polls: 0, bad: 0, unstable: 0 };
      sum.stays += item.stays;
      sum.minutes += item.voiceMinutes;
      sum.polls += item.polls.count;
      sum.bad += item.polls.bad;
      sum.unstable += item.polls.unstable;
      sums.set(key, sum);
    }
  }
  return [...sums]
    .map(([key, sum]) => ({
      key,
      name: names[key] ?? key,
      stays: sum.stays,
      hours: sum.minutes / 60,
      bad: sum.polls > 0 ? (100 * sum.bad) / sum.polls : null,
      unstable: sum.polls > 0 ? (100 * sum.unstable) / sum.polls : null
    }))
    .sort((a, b) => b.hours - a.hours);
}
