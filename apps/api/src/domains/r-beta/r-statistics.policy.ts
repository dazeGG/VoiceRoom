// Which days a report may be about, and how long it is kept one by one. Days
// are calendar dates; the reporter's is local, the server's is UTC.

import { R_STATISTICS_KEEP_DAYS } from '@voiceroom/shared/contracts/r-beta';

export const R_REPORT_MAX_AGE_DAYS = 14;
const DAY_MS = 24 * 60 * 60 * 1000;

/** The UTC date `days` after the moment `at`. */
export function utcDate(at: number, days = 0): string {
  return new Date(at + days * DAY_MS).toISOString().slice(0, 10);
}

/** A real date, at most 14 days old and at most one day ahead. */
export function isReportableDay(day: string, at: number): boolean {
  const parsed = Date.parse(`${day}T00:00:00Z`);
  if (!Number.isFinite(parsed) || utcDate(parsed) !== day) return false;
  return day >= utcDate(at, -R_REPORT_MAX_AGE_DAYS) && day <= utcDate(at, 1);
}

/** The newest day whose reports have been kept long enough. */
export function lastExpiredDay(at: number): string {
  return utcDate(at, -R_STATISTICS_KEEP_DAYS);
}
