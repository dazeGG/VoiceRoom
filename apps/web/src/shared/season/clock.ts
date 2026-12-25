/**
 * The one clock of the New Year feature: the viewer's local time, or the one a test or a dev
 * build asked for. Every "now" of the season goes through `seasonNow()`.
 */
let source: (() => number) | null = null;
let devShift: number | undefined;

/** Dev-only: `?newyearNow=2026-12-31T23:59:30` (local time) starts the clock there; it runs on from it. */
function readDevShift(): number {
  if (!import.meta.env.DEV) return 0;
  const value = new URLSearchParams(globalThis.location?.search ?? '').get('newyearNow');
  if (!value) return 0;
  const start = new Date(value).getTime();
  return Number.isNaN(start) ? 0 : start - Date.now();
}

/** Replaces the clock; `null` goes back to the real one. */
export function setSeasonClock(next: (() => number) | null): void {
  source = next;
}

export function seasonNow(): Date {
  if (source) return new Date(source());
  // Read once: a navigation inside the app drops the query, the clock keeps running.
  devShift ??= readDevShift();
  return new Date(Date.now() + devShift);
}
