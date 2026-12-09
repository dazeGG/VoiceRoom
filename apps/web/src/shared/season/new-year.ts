import { readStorage, removeStorage, writeStorage } from '@/shared/storage';

/** Dev-only switch kept in localStorage: `?newyear=1` sets it, `?newyear=0` clears it. */
export const NEW_YEAR_FORCE_STORAGE_KEY = 'voiceroom.newYearForce';

/**
 * The festive season runs from 15 December 00:00 to 14 January 23:59 in the
 * viewer's local time. Months are zero-based: 11 is December, 0 is January.
 */
export function isNewYearWindow(now: Date): boolean {
  const month = now.getMonth();
  const day = now.getDate();
  return (month === 11 && day >= 15) || (month === 0 && day <= 14);
}

/**
 * Forces the season on for testing outside the window. It exists in dev builds only
 * (`import.meta.env.DEV`); a production build never reads any of the switches.
 * Switches: `VITE_NEW_YEAR_FORCE=1`, the `?newyear=1` query (remembered in
 * localStorage; `?newyear=0` forgets it) or localStorage `voiceroom.newYearForce=1`.
 */
export function isNewYearForced(): boolean {
  if (!import.meta.env.DEV) return false;
  if (import.meta.env.VITE_NEW_YEAR_FORCE === '1') return true;
  const query = new URLSearchParams(globalThis.location?.search ?? '').get('newyear');
  if (query === '1') writeStorage(NEW_YEAR_FORCE_STORAGE_KEY, '1');
  else if (query === '0') removeStorage(NEW_YEAR_FORCE_STORAGE_KEY);
  return readStorage(NEW_YEAR_FORCE_STORAGE_KEY) === '1';
}

/** Whether anything festive may show right now. */
export function isNewYearSeason(now: Date = new Date()): boolean {
  return isNewYearWindow(now) || isNewYearForced();
}
