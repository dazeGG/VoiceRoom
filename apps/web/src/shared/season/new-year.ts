import { NEW_YEAR_2027_END, NEW_YEAR_2027_START } from '@voiceroom/shared/new-year-2027';
import { readStorage, removeStorage, writeStorage } from '@/shared/storage';

/** Dev-only switch kept in localStorage: `?newyear=1` sets it, `?newyear=0` clears it. */
export const NEW_YEAR_FORCE_STORAGE_KEY = 'voiceroom.newYearForce';
export const NEW_YEAR_2027_ART = '/events/new-year-2027.webp';

/** Use the viewer's local time for the New Year 2027 event. */
export function isNewYearWindow(now: Date): boolean {
  return now >= new Date(...NEW_YEAR_2027_START) && now < new Date(...NEW_YEAR_2027_END);
}

export function nextNewYearBoundary(now: Date): Date | undefined {
  return [new Date(...NEW_YEAR_2027_START), new Date(...NEW_YEAR_2027_END)].find((boundary) => boundary > now);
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
