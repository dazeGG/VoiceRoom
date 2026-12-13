// The overview's week: five metrics (the rest are on the Audience page); the seven finished Moscow days before today against the seven before them, one value a day.

import type { ProductDay } from '@voiceroom/shared/contracts/admin';
import type { AcquisitionReport, MetricsReport } from '@voiceroom/shared/contracts/metrics';
import type { ExplorerMetric } from '../../charts/metric-explorer.ts';
import { formatCount, formatHours } from '../../format.ts';
import { moscowDay } from '../../time-range.ts';
import { hasCoverage } from '../metric-report.ts';

const DAY = 86_400_000;
const WEEK = 7;

/** The Moscow day keys of the two weeks that end the day before `today`, oldest first. */
export function weekKeys(today: string): { current: string[]; previous: string[] } {
  const start = Date.parse(`${today}T00:00:00+03:00`);
  const keys = (first: number) => Array.from({ length: WEEK }, (_, index) => moscowDay(start + (first + index) * DAY));
  return { current: keys(-WEEK), previous: keys(-2 * WEEK) };
}

/** Days of the two weeks that the product answer has none of are not measured, not zero. */
const series = (keys: readonly string[], pick: (key: string) => number | null | undefined): (number | null)[] =>
  keys.map((key) => pick(key) ?? null);

export interface WeekInput {
  today: string;
  days: readonly ProductDay[];
  report: MetricsReport | null;
  site: AcquisitionReport | null;
}

export interface Week {
  /** The days of the chart as «14.11»'s source keys. */
  keys: string[];
  metrics: ExplorerMetric[];
}

export function weekMetrics({ today, days, report, site }: WeekInput): Week {
  const { current, previous } = weekKeys(today);
  const byDay = new Map(days.map((day) => [day.day, day]));
  const perDay =
    (pick: (day: ProductDay) => number) =>
    (key: string): number | null | undefined => {
      const day = byDay.get(key);
      return day ? pick(day) : null;
    };
  const both = (pick: (day: ProductDay) => number) => ({
    current: series(current, perDay(pick)),
    previous: series(previous, perDay(pick))
  });
  const count = (value: number) => formatCount(Math.round(value * 10) / 10);

  const metrics: ExplorerMetric[] = [
    {
      id: 'active',
      label: 'Активные аккаунты',
      ...both((day) => day.activeAccounts),
      mode: 'average',
      format: count,
      what: 'Сколько аккаунтов заходило за день, в среднем по дням.'
    },
    {
      id: 'voice',
      label: 'Часы в войсе',
      ...both((day) => day.voiceAccountHours + day.voiceGuestHours),
      mode: 'sum',
      format: formatHours,
      what: 'Время в голосе аккаунтов и гостей вместе, сумма за неделю. Заход относится к дню, в который начался.'
    },
    {
      id: 'registrations',
      label: 'Регистрации',
      ...both((day) => day.newAccounts),
      mode: 'sum',
      format: count,
      what: 'Новые аккаунты, сумма за неделю.'
    },
    {
      id: 'messages',
      label: 'Сообщения',
      ...both((day) => day.roomMessages + day.directMessages),
      mode: 'sum',
      format: count,
      what: 'В комнатах и в личных сообщениях, включая удалённые позже; сумма за неделю.'
    },
    {
      id: 'joins',
      label: 'Заходы в войс',
      ...both((day) => day.voiceJoins),
      mode: 'sum',
      format: count,
      what: 'Сколько раз заходили в голос, сумма за неделю.'
    }
  ];

  const meaningful = meaningfulPeople(report, current, previous);
  if (meaningful) metrics[0] = meaningful;
  const visits = siteVisits(site, current, previous);
  if (visits) metrics[metrics.length - 1] = visits;
  return { keys: current, metrics };
}

/** People who did something meaningful that day, where the report covers it. */
function meaningfulPeople(
  report: MetricsReport | null,
  current: readonly string[],
  previous: readonly string[]
): ExplorerMetric | null {
  if (!report) return null;
  const byDay = new Map(report.activity.map((entry) => [entry.date, entry.windows.dau]));
  const pick = (key: string) => {
    const dau = byDay.get(key);
    return dau && hasCoverage(dau.coverage) ? dau.people : null;
  };
  const now = series(current, pick);
  if (!now.some((value) => value !== null)) return null;
  const provisional = current.some((key) => byDay.get(key)?.coverage.provisional);
  const caveat = provisional ? ' Предварительно: данные последних дней ещё уточняются.' : '';
  return {
    id: 'meaningful',
    label: 'Люди с действием',
    current: now,
    previous: series(previous, pick),
    mode: 'average',
    format: (value) => formatCount(Math.round(value * 10) / 10),
    what: `Люди, которые за день говорили в голосе от 60 секунд, писали, ставили реакции, звонили или создавали комнаты; в среднем по дням.${caveat}`
  };
}

/** Visits of the public site, only where the report carries a value for each day. */
function siteVisits(
  site: AcquisitionReport | null,
  current: readonly string[],
  previous: readonly string[]
): ExplorerMetric | null {
  if (!site || !site.available || !site.days) return null;
  const byDay = new Map(site.days.map((day) => [day.date, day.visits]));
  const now = series(current, (key) => byDay.get(key));
  if (!now.some((value) => value !== null)) return null;
  return {
    id: 'visits',
    label: 'Визиты на сайт',
    current: now,
    previous: series(previous, (key) => byDay.get(key)),
    mode: 'sum',
    format: (value) => formatCount(Math.round(value)),
    what: 'Визиты на публичный сайт, сумма за неделю.'
  };
}

/** «+1 к тому же времени прошлой недели», or «без изменений …»; null when there is nothing to compare with. */
export function deltaText(current: number, previous: number | null | undefined, unit: string): string | null {
  if (previous === null || previous === undefined) return null;
  const change = Math.round((current - previous) * 10) / 10;
  if (change === 0) return `без изменений ${unit}`;
  const shown = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 1, signDisplay: 'exceptZero' }).format(change);
  return `${shown} ${unit}`;
}
