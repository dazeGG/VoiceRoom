export const METRICS_TIMEZONE = 'Europe/Moscow';
export const METRICS_DEFINITION = 1;
export const VOICE_COVERAGE_START = Date.parse('2026-10-15T17:17:58Z');

export const DAY_MS = 86_400_000;
export const FREEZE_GRACE_DAYS = 7;
export const METRICS_MAX_STAY_DAYS = 7;
const MOSCOW_OFFSET_MS = 10_800_000;

export const moscowDay = (at: number): number => Math.floor((at + MOSCOW_OFFSET_MS) / DAY_MS);
export const moscowMidnight = (day: number): number => day * DAY_MS - MOSCOW_OFFSET_MS;
export const moscowWeek = (day: number): number => Math.floor((day + 3) / 7) * 7 - 3;
export const calendarDate = (day: number): string => new Date(day * DAY_MS).toISOString().slice(0, 10);
export const calendarDay = (date: string): number => Date.parse(`${date}T00:00:00Z`) / DAY_MS;

export const FIRST_DAY = moscowDay(VOICE_COVERAGE_START);
export const FIRST_WEEK = moscowWeek(FIRST_DAY);

export function metricsCoverage(from: number, through: number, observedFrom: number, asOf: number) {
  const start = Math.max(from, observedFrom);
  const end = Math.min(through, asOf);
  return {
    from: new Date(from).toISOString(),
    through: new Date(through).toISOString(),
    observedFrom: start < end ? new Date(start).toISOString() : null,
    observedThrough: start < end ? new Date(end).toISOString() : null,
    partial: from < observedFrom,
    provisional: through > asOf
  };
}
