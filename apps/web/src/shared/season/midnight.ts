import { NEW_YEAR_2027_MIDNIGHT } from '@voiceroom/shared/new-year-2027';

/** How long the banner after the greeting stays if nobody closes it. */
export const MIDNIGHT_BANNER_MS = 10 * 60 * 1000;

/** The longest delay `setTimeout` takes (a signed 32-bit number of milliseconds). */
export const MAX_TIMER_MS = 2 ** 31 - 1;

/** Dev-only: `?newyearMidnight=1` means "midnight is 15 s after I join a call". */
export function isMidnightForced(): boolean {
  if (!import.meta.env.DEV) return false;
  return new URLSearchParams(globalThis.location?.search ?? '').get('newyearMidnight') === '1';
}

/** The start of 2027 in the viewer's local time, epoch milliseconds. */
export function newYearMidnight(): number {
  return new Date(...NEW_YEAR_2027_MIDNIGHT).getTime();
}

/** The «Новогодняя ночь» hat is for voice before 8:00 on 1 January, local time. */
export const NEW_YEAR_NIGHT_MS = 8 * 60 * 60 * 1000;

/** 1 January 2027 in the viewer's local time, the whole day. */
export function isNewYearsDay(now: Date): boolean {
  return now.getFullYear() === 2027 && now.getMonth() === 0 && now.getDate() === 1;
}

/** Milliseconds from `now` to the start of 2027 in the viewer's local time. */
export function msUntilNewYear(now: Date): number {
  return newYearMidnight() - now.getTime();
}
