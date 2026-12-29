import { MAX_TIMER_MS, NEW_YEAR_NIGHT_MS, newYearMidnight } from '@/shared/season/midnight';

/**
 * What «Новогодняя ночь» means to a guest right now: `before` is 31 December, `night` is
 * 1 January before 8:00, both local; `null` is any other time.
 */
export type GuestNight = 'before' | 'night' | null;

const DAY_MS = 24 * 60 * 60 * 1000;

/** 31 December 00:00, midnight and 8:00 on 1 January. */
function boundaries(): [eve: number, midnight: number, morning: number] {
  const midnight = newYearMidnight();
  return [midnight - DAY_MS, midnight, midnight + NEW_YEAR_NIGHT_MS];
}

export function guestNightStage(now: Date): GuestNight {
  const [eve, midnight, morning] = boundaries();
  const at = now.getTime();
  if (at < eve || at >= morning) return null;
  return at < midnight ? 'before' : 'night';
}

/** Milliseconds until the stage changes next, capped to what a timer takes. */
export function msUntilGuestNightChange(now: Date): number | undefined {
  const next = boundaries().find((boundary) => boundary > now.getTime());
  return next === undefined ? undefined : Math.min(next - now.getTime(), MAX_TIMER_MS);
}

/** 8:00 on 1 January, local time: the end of the night. */
export function guestNightEnd(): number {
  return boundaries()[2];
}
