import { NEW_YEAR_2027_MIDNIGHT } from '@voiceroom/shared/new-year-2027';

/** How long the «С Новым годом» banner stays if nobody closes it. */
export const MIDNIGHT_BANNER_MS = 10 * 60 * 1000;

/** The longest delay `setTimeout` takes (a signed 32-bit number of milliseconds). */
export const MAX_TIMER_MS = 2 ** 31 - 1;

/** Dev-only: `?newyearMidnight=1` makes the banner come at once for whoever is in a room call. */
export function isMidnightForced(): boolean {
  if (!import.meta.env.DEV) return false;
  return new URLSearchParams(globalThis.location?.search ?? '').get('newyearMidnight') === '1';
}

/** Milliseconds from `now` to the start of 2027 in the viewer's local time. */
export function msUntilNewYear(now: Date): number {
  return new Date(...NEW_YEAR_2027_MIDNIGHT).getTime() - now.getTime();
}
