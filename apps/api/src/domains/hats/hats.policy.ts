// The rules of the New Year hats that need no database: the event window,
// the time zone the 1 January hat reads, and when a rule earns a hat.

import {
  ANTLERS_GOAL_MINUTES,
  DEFAULT_HAT_TIME_ZONE,
  PARTY_MIN_PEOPLE,
  isHatId,
  type HatId
} from '@voiceroom/shared/contracts/hats';
import { NEW_YEAR_2027_END, NEW_YEAR_2027_MIDNIGHT, NEW_YEAR_2027_START } from '@voiceroom/shared/new-year-2027';

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
// Moscow has no daylight saving time, so the event edges are fixed offsets.
const MOSCOW_OFFSET_MS = 3 * HOUR_MS;
const EVENT_START = Date.UTC(...NEW_YEAR_2027_START) - MOSCOW_OFFSET_MS;
const EVENT_END = Date.UTC(...NEW_YEAR_2027_END) - MOSCOW_OFFSET_MS;
/** Local hour before which a voice seat on 1 January earns the midnight hat. */
const MIDNIGHT_BEFORE_HOUR = 8;

let seasonForced = false;
let midnightForced = false;

/** Development only (config NEW_YEAR_FORCE): treat every moment as inside the event. */
export function forceHatSeason(forced: boolean): void {
  seasonForced = forced;
}

/** Development only (config NEW_YEAR_FORCE_MIDNIGHT): treat every moment as inside the midnight hat window. */
export function forceMidnightWindow(forced: boolean): void {
  midnightForced = forced;
}

/** The New Year 2027 event in Moscow, or always while forced. */
export function isHatSeason(now: number): boolean {
  return seasonForced || (now >= EVENT_START && now < EVENT_END);
}

/** The event start, with a rolling date for antlers progress in a forced preview. */
export function seasonStart(now: number): number {
  if (!seasonForced) return EVENT_START;
  const [, month, day] = NEW_YEAR_2027_START;
  const year = new Date(now + MOSCOW_OFFSET_MS).getUTCFullYear();
  const start = Date.UTC(year, month, day) - MOSCOW_OFFSET_MS;
  return start > now ? Date.UTC(year - 1, month, day) - MOSCOW_OFFSET_MS : start;
}

/** The stored hat, or null when it is not one of ours. */
export function cleanHat(value: unknown): HatId | null {
  return isHatId(value) ? value : null;
}

/** What other people see on the avatar: the worn hat, only while the event lasts. */
export function exposedHat(worn: HatId | null | undefined, now: number): HatId | null {
  return worn && isHatSeason(now) ? worn : null;
}

/** The canonical name of a real IANA zone, else undefined. */
function canonicalTimeZone(value: unknown): string | undefined {
  if (typeof value !== 'string' || !/^[A-Za-z][A-Za-z0-9_+-]*(\/[A-Za-z0-9_+-]+){0,2}$/.test(value)) {
    return undefined;
  }
  try {
    return new Intl.DateTimeFormat('en-US', { timeZone: value }).resolvedOptions().timeZone;
  } catch {
    return undefined;
  }
}

/** The client's zone when it is a real IANA name, else Europe/Moscow. */
export function resolveHatTimeZone(value: unknown): string {
  return canonicalTimeZone(value) ?? DEFAULT_HAT_TIME_ZONE;
}

/** How far the wall clock of the formatter's zone is ahead of UTC at the whole second `at`. */
function zoneOffset(format: Intl.DateTimeFormat, at: number): number {
  const parts = format.formatToParts(at);
  const field = (type: string) => Number(parts.find((part) => part.type === type)?.value);
  return (
    Date.UTC(field('year'), field('month') - 1, field('day'), field('hour'), field('minute'), field('second')) - at
  );
}

// Keyed by canonical zone name, so it holds no more entries than there are zones.
const newYearInstants = new Map<string, number>();

/** Epoch ms of 1 January 2027 00:00 in the client's zone; undefined unless it named a real one. */
export function newYearInstant(value: unknown): number | undefined {
  const timeZone = canonicalTimeZone(value);
  if (timeZone === undefined) return undefined;
  let instant = newYearInstants.get(timeZone);
  if (instant === undefined) {
    const format = new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric',
      hourCycle: 'h23'
    });
    const wall = Date.UTC(...NEW_YEAR_2027_MIDNIGHT);
    // The offset at the first guess may differ from the one at midnight itself, so it is read twice.
    instant = wall - zoneOffset(format, wall - zoneOffset(format, wall));
    newYearInstants.set(timeZone, instant);
  }
  return instant;
}

/** In voice on 1 January 2027 before 08:00 where the client is. */
export function earnsMidnight(now: number, timeZone: string): boolean {
  if (midnightForced) return true;
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    hourCycle: 'h23'
  }).formatToParts(now);
  const field = (type: string) => Number(parts.find((part) => part.type === type)?.value);
  const [year, month, day] = NEW_YEAR_2027_MIDNIGHT;
  return (
    (seasonForced || field('year') === year) &&
    field('month') === month + 1 &&
    field('day') === day &&
    field('hour') < MIDNIGHT_BEFORE_HOUR
  );
}

/** The next minute to check voice seats: from the first midnight (UTC+14) to the last 08:00 (UTC-12). */
export function nextMidnightCheck(now: number): number | undefined {
  const [eventYear, month, day] = NEW_YEAR_2027_MIDNIGHT;
  const year = seasonForced ? new Date(now + 14 * HOUR_MS).getUTCFullYear() : eventYear;
  const midnight = Date.UTC(year, month, day);
  const first = midnight - 14 * HOUR_MS;
  const nextMinute = Math.floor(now / MINUTE_MS) * MINUTE_MS + MINUTE_MS;
  if (midnightForced) return nextMinute;
  if (now < first) return first;
  if (now < midnight + (12 + MIDNIGHT_BEFORE_HOUR) * HOUR_MS) return nextMinute;
  return seasonForced ? Date.UTC(year + 1, month, day) - 14 * HOUR_MS : undefined;
}

/** Three people at once, the wearer included. */
export function earnsParty(peopleInCall: number): boolean {
  return peopleInCall >= PARTY_MIN_PEOPLE;
}

export function earnsAntlers(voiceMinutes: number): boolean {
  return voiceMinutes >= ANTLERS_GOAL_MINUTES;
}
