// What the retention tables show: a heat cell for each window of each cohort, and the two averages above them.

import type { RetentionWeek } from '@voiceroom/shared/contracts/admin';
import { RETENTION_WINDOWS, type MetricsRetention } from '@voiceroom/shared/contracts/metrics';
import { formatCount, plural } from '../../format.ts';
import { formatDayMonth } from '../day-series.ts';
import { hasCoverage } from '../metric-report.ts';

const DAY = 86_400_000;
/** Cohorts under this many people show their counts, never a percent. */
export const MIN_COHORT = 5;

export type HeatCell =
  | { kind: 'empty' }
  | { kind: 'rate'; percent: number; mark?: string | undefined }
  | { kind: 'count'; text: string; mark?: string | undefined };

export interface HeatRow {
  key: string;
  label: string;
  /** Quiet words under the label. */
  sub?: string | undefined;
  size: string;
  cells: HeatCell[];
}

export const RETENTION_COLUMNS = ['Через неделю', 'Через 2 недели', 'Через 4 недели'] as const;
export const REGISTRATION_COLUMNS = ['На 1–7 день', 'На 8–14 день', 'На 15–30 день'] as const;

const markOf = (coverage: { provisional: boolean; partial: boolean }) =>
  coverage.provisional ? 'предв.' : coverage.partial ? 'неполно' : undefined;

/** The rows of the first-observed cohorts, the newest last as the reports give them. */
export function cohortRows(weeks: readonly MetricsRetention[]): HeatRow[] {
  return weeks.map((week) => {
    const known = hasCoverage(week.coverage) && week.cohortSize > 0;
    return {
      key: week.date,
      label: formatDayMonth(week.date),
      sub: week.coverage.partial && known ? 'Неполный учёт' : undefined,
      size: known ? formatCount(week.cohortSize) : '—',
      cells: RETENTION_WINDOWS.map((window): HeatCell => {
        const cell = week.windows[window];
        if (!known || cell.retained === null) return { kind: 'empty' };
        const mark = markOf(cell.coverage);
        if (cell.rate !== null) return { kind: 'rate', percent: cell.rate * 100, mark };
        return { kind: 'count', text: `${formatCount(cell.retained)} из ${formatCount(week.cohortSize)}`, mark };
      })
    };
  });
}

export interface RetentionAverage {
  percent: number;
  cohorts: number;
}

/**
 * The share of people who came back in a window, weighted by the size of the cohorts: of the
 * cohorts whose window is over and counted. Unknown when too few people stand behind it to show a percent.
 */
export function weightedAverage(
  weeks: readonly MetricsRetention[],
  window: 'w1' | 'w2' | 'w4'
): RetentionAverage | null {
  let people = 0;
  let back = 0;
  let cohorts = 0;
  for (const week of weeks) {
    const cell = week.windows[window];
    if (!hasCoverage(week.coverage) || week.cohortSize === 0) continue;
    if (cell.retained === null || cell.coverage.provisional || cell.coverage.partial) continue;
    people += week.cohortSize;
    back += cell.retained;
    cohorts += 1;
  }
  return people >= MIN_COHORT ? { percent: (back / people) * 100, cohorts } : null;
}

export const weeksText = (count: number): string => `${String(count)} ${plural(count, ['неделю', 'недели', 'недель'])}`;

/** Whether a span after registration has begun for the week's first accounts: before that its 0% means nothing. */
const reached = (week: string, firstDay: number, now: number) =>
  Date.parse(`${week}T00:00:00+03:00`) + firstDay * DAY <= now;

const SPANS = [
  { key: 'returnedWeek1Pct', firstDay: 1 },
  { key: 'returnedWeek2Pct', firstDay: 8 },
  { key: 'returnedMonth1Pct', firstDay: 15 }
] as const;

/** The rows of the registration weeks, from the product days. */
export function registrationRows(weeks: readonly RetentionWeek[], now: number): HeatRow[] {
  return weeks.map((week) => ({
    key: week.week,
    label: formatDayMonth(week.week),
    size: formatCount(week.accounts),
    cells: SPANS.map((span): HeatCell =>
      reached(week.week, span.firstDay, now) ? { kind: 'rate', percent: week[span.key] } : { kind: 'empty' }
    )
  }));
}
