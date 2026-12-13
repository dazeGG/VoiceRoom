// Moscow days as 'YYYY-MM-DD' keys: the axis of a daily chart, a series set on it, and the words for a span of days.

import { plural } from '../format.ts';
import { PRODUCT_PRESETS, type TimeRange } from '../time-range.ts';

const DAY_MS = 86_400_000;

const dayNumber = (day: string) => Math.round(Date.parse(`${day}T00:00:00Z`) / DAY_MS);
const dayKey = (number: number) => new Date(number * DAY_MS).toISOString().slice(0, 10);

export const addDays = (day: string, count: number): string => dayKey(dayNumber(day) + count);

/** How many days from `from` to `to`; negative when `to` is earlier. */
export const daysBetween = (from: string, to: string): number => dayNumber(to) - dayNumber(from);

/** Every day from `from` to `to`, both included. */
export function dayRange(from: string, to: string): string[] {
  const count = daysBetween(from, to) + 1;
  return count > 0 ? Array.from({ length: count }, (_, index) => addDays(from, index)) : [];
}

/** The sorted days that are in any of the lists. */
export const unionOfDays = (...lists: readonly (readonly string[])[]): string[] => [...new Set(lists.flat())].sort();

/**
 * A series on an axis of days: the value of each day, or null where the day has none. With a
 * shift, each axis day takes the value from that many days earlier: the previous period under the current one.
 */
export function seriesOn(
  axis: readonly string[],
  values: ReadonlyMap<string, number | null>,
  shift = 0
): (number | null)[] {
  return axis.map((day) => values.get(shift === 0 ? day : addDays(day, -shift)) ?? null);
}

const dayMonth = new Intl.DateTimeFormat('ru-RU', { timeZone: 'UTC', day: 'numeric', month: 'long' });
const at = (day: string) => new Date(`${day}T00:00:00Z`);

/** The month in the case a date takes: 'декабря'. */
const monthOf = (day: string): string => dayMonth.format(at(day)).split(' ').slice(1).join(' ');

/** '15 октября'. */
export const formatDayMonth = (day: string): string => dayMonth.format(at(day));

/** '7–13 декабря' within a month, '30 ноября – 6 декабря' across two, one day alone as '7 декабря'. */
export function formatDayRange(from: string, to: string): string {
  if (from === to) return formatDayMonth(from);
  const sameMonth = from.slice(0, 7) === to.slice(0, 7);
  if (!sameMonth) return `${formatDayMonth(from)} – ${formatDayMonth(to)}`;
  return `${String(Number(from.slice(8)))}–${String(Number(to.slice(8)))} ${monthOf(to)}`;
}

/** A week by its Monday: '7–13 декабря'. */
export const formatWeek = (monday: string): string => formatDayRange(monday, addDays(monday, 6));

export const formatDaysCount = (count: number): string => `${String(count)} ${plural(count, ['день', 'дня', 'дней'])}`;

export interface PeriodWords {
  /** Over the big figure: «30 дней», «7–13 декабря». */
  period: string;
  /** What the two lines of the chart are called. */
  legend: { current: string; previous: string };
}

/** A period in words, for a range and the days it came to. */
export function periodWords(range: TimeRange, days: readonly string[]): PeriodWords {
  const first = days[0];
  const last = days.at(-1);
  if (range.kind === 'preset') {
    const span = PRODUCT_PRESETS.find((preset) => preset.id === range.id)?.spanMs ?? null;
    if (span !== null) {
      const count = Math.round(span / DAY_MS);
      return {
        period: formatDaysCount(count),
        legend: { current: `эти ${formatDaysCount(count)}`, previous: `прошлые ${formatDaysCount(count)}` }
      };
    }
    return { period: 'всё время', legend: { current: 'этот период', previous: 'прошлый период' } };
  }
  return {
    period: first && last ? formatDayRange(first, last) : 'период',
    legend: { current: 'этот период', previous: 'прошлый период' }
  };
}

/** Whether a previous period lines up with the current: as many days, so each day has its counterpart. */
export const comparable = (current: number, previous: number): boolean => current > 0 && current === previous;
