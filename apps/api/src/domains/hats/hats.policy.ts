// The rules of the New Year hats that need no database: the season window,
// the time zone the 1 January hat reads, and when a rule earns a hat.

import {
  ANTLERS_GOAL_MINUTES,
  DEFAULT_HAT_TIME_ZONE,
  PARTY_MIN_PEOPLE,
  isHatId,
  type HatId
} from '@voiceroom/shared/contracts/hats';

// Moscow has no daylight saving time, so the season edges are fixed offsets.
const MOSCOW_OFFSET_MS = 3 * 60 * 60 * 1000;
const SEASON_START = { month: 12, day: 15 };
const SEASON_END = { month: 1, day: 14 };
/** Local hour before which a join on 1 January earns the midnight hat. */
const MIDNIGHT_BEFORE_HOUR = 8;

function moscowDate(now: number): { year: number; month: number; day: number } {
  const date = new Date(now + MOSCOW_OFFSET_MS);
  return { year: date.getUTCFullYear(), month: date.getUTCMonth() + 1, day: date.getUTCDate() };
}

let seasonForced = false;

/** Development only (config NEW_YEAR_FORCE): treat every moment as inside the season. */
export function forceHatSeason(forced: boolean): void {
  seasonForced = forced;
}

/** 15 December 00:00 to 14 January 23:59 in Moscow, or always while forced. */
export function isHatSeason(now: number): boolean {
  if (seasonForced) return true;
  const { month, day } = moscowDate(now);
  return (
    (month === SEASON_START.month && day >= SEASON_START.day) || (month === SEASON_END.month && day <= SEASON_END.day)
  );
}

/** The Moscow midnight of 15 December that opened the season `now` is in, or the next one when it is not. */
export function seasonStart(now: number): number {
  const { year, month } = moscowDate(now);
  const startYear = month <= SEASON_END.month ? year - 1 : year;
  const start = Date.UTC(startYear, SEASON_START.month - 1, SEASON_START.day) - MOSCOW_OFFSET_MS;
  // A forced season out of its window counts from the last 15 December, so antlers time can add up.
  return seasonForced && start > now
    ? Date.UTC(startYear - 1, SEASON_START.month - 1, SEASON_START.day) - MOSCOW_OFFSET_MS
    : start;
}

/** The stored hat, or null when it is not one of ours. */
export function cleanHat(value: unknown): HatId | null {
  return isHatId(value) ? value : null;
}

/** What other people see on the avatar: the worn hat, only while the season lasts. */
export function exposedHat(worn: HatId | null | undefined, now: number): HatId | null {
  return worn && isHatSeason(now) ? worn : null;
}

/** The client's zone when it is a real IANA name, else Europe/Moscow. */
export function resolveHatTimeZone(value: unknown): string {
  if (typeof value !== 'string' || !/^[A-Za-z][A-Za-z0-9_+-]*(\/[A-Za-z0-9_+-]+){0,2}$/.test(value)) {
    return DEFAULT_HAT_TIME_ZONE;
  }
  try {
    return new Intl.DateTimeFormat('en-US', { timeZone: value }).resolvedOptions().timeZone;
  } catch {
    return DEFAULT_HAT_TIME_ZONE;
  }
}

/** Joining voice on 1 January before 08:00 where the client is; 08:00 itself is too late. */
export function earnsMidnight(now: number, timeZone: string): boolean {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    hourCycle: 'h23'
  }).formatToParts(now);
  const field = (type: string) => Number(parts.find((part) => part.type === type)?.value);
  return field('month') === 1 && field('day') === 1 && field('hour') < MIDNIGHT_BEFORE_HOUR;
}

/** Three people at once, the wearer included. */
export function earnsParty(peopleInCall: number): boolean {
  return peopleInCall >= PARTY_MIN_PEOPLE;
}

export function earnsAntlers(voiceMinutes: number): boolean {
  return voiceMinutes >= ANTLERS_GOAL_MINUTES;
}
