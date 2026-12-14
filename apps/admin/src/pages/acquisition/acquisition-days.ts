// Moscow date keys ('2026-12-07') as the acquisition pages show them: spans in words, weeks, sums of what was observed.

const DAY = 86_400_000;
const at = (date: string) => Date.parse(`${date}T00:00:00Z`);
const keyOf = (ms: number) => new Date(ms).toISOString().slice(0, 10);

const dayMonth = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'long', timeZone: 'UTC' });
const dayMonthYear = new Intl.DateTimeFormat('ru-RU', {
  day: 'numeric',
  month: 'long',
  year: 'numeric',
  timeZone: 'UTC'
});
const dayOnly = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', timeZone: 'UTC' });
const monthOnly = new Intl.DateTimeFormat('ru-RU', { month: 'long', timeZone: 'UTC' });

/** '7 декабря' for one day, '7–13 декабря' within a month, '30 ноября – 6 декабря' across months. */
export function formatSpan(from: string, to: string): string {
  const start = at(from);
  const end = at(to);
  if (from === to) return dayMonth.format(start);
  const sameYear = from.slice(0, 4) === to.slice(0, 4);
  if (!sameYear) return `${dayMonthYear.format(start)} – ${dayMonthYear.format(end)}`;
  if (monthOnly.format(start) === monthOnly.format(end)) {
    return `${dayOnly.format(start)}–${dayMonth.format(end)}`;
  }
  return `${dayMonth.format(start)} – ${dayMonth.format(end)}`;
}

/** The Monday of the week a date is in. */
function mondayOf(date: string): string {
  const weekday = (new Date(at(date)).getUTCDay() + 6) % 7;
  return keyOf(at(date) - weekday * DAY);
}

export interface Week<T> {
  /** The first and last date of the week that the range holds: a week cut by the range's edge is shorter. */
  from: string;
  to: string;
  days: T[];
}

/** The dates grouped by their week (Monday to Sunday, Moscow), the newest week first. */
export function weeksOf<T extends { date: string }>(days: readonly T[]): Week<T>[] {
  const weeks = new Map<string, T[]>();
  for (const day of days) {
    const monday = mondayOf(day.date);
    weeks.set(monday, [...(weeks.get(monday) ?? []), day]);
  }
  return [...weeks.entries()]
    .sort(([left], [right]) => (left < right ? 1 : -1))
    .map(([, group]) => {
      const dates = group.map((day) => day.date).sort();
      return { from: dates[0] ?? '', to: dates.at(-1) ?? '', days: group };
    });
}

/** The sum of what was measured; null when nothing was, because an unobserved date is not zero. */
export function sumKnown(values: readonly (number | null)[]): number | null {
  const known = values.filter((value): value is number => value !== null);
  return known.length === 0 ? null : known.reduce((total, value) => total + value, 0);
}

/** Whether every point of a series was measured, and there is at least one. */
export function fullyObserved(values: readonly (number | null)[] | undefined): values is readonly number[] {
  return !!values && values.length > 0 && values.every((value) => value !== null);
}

/** '30 дней' for the period over a figure, and the legend words that go with it when «эти N дней» reads right. */
export function periodWords(days: number): { period: string; legend?: { current: string; previous: string } } {
  const tens = days % 100;
  const units = days % 10;
  const many = (tens >= 11 && tens <= 14) || units === 0 || units >= 5;
  const word = many ? 'дней' : units === 1 ? 'день' : 'дня';
  const period = `${String(days)} ${word}`;
  return many ? { period } : { period, legend: { current: 'этот период', previous: 'прошлый период' } };
}
