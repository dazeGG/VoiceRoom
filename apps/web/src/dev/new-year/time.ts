/**
 * The sandbox's time. One timeline for every frame: `t` is milliseconds relative to midnight in
 * Moscow. A frame shows one simulated person, so its season clock is this machine's local time
 * shifted to read as that person's wall clock.
 */
import { newYearMidnight } from '@/shared/season/midnight';

export const SECOND = 1000;
export const MINUTE = 60 * SECOND;
export const HOUR = 60 * MINUTE;

export const ZONES = {
  moscow: { offset: 3, city: 'Москва' },
  kaliningrad: { offset: 2, city: 'Калининград' },
  samara: { offset: 4, city: 'Самара' },
  yekaterinburg: { offset: 5, city: 'Екатеринбург' }
} as const;
export type Zone = keyof typeof ZONES;

/** The moment on the shared timeline when `zone` reaches 2027. */
export function midnightOf(zone: Zone): number {
  return (ZONES.moscow.offset - ZONES[zone].offset) * HOUR;
}

/** The season clock of a frame in `zone` at the shared moment `t`. */
export function frameTime(t: number, zone: Zone): number {
  return newYearMidnight() + t - midnightOf(zone);
}

/** `newYearAt` of a person in `of`, in the terms of a frame whose viewer is in `viewer`. */
export function newYearAtFor(of: Zone, viewer: Zone): number {
  return frameTime(midnightOf(of), viewer);
}

/** «31 декабря, 23:59:50» for the wall clock of `zone` at `t`. */
export function wallClock(t: number, zone: Zone): string {
  const date = new Date(frameTime(t, zone));
  const two = (value: number) => String(value).padStart(2, '0');
  const day = date.getMonth() === 11 ? `${date.getDate()} декабря` : `${date.getDate()} января`;
  return `${day}, ${two(date.getHours())}:${two(date.getMinutes())}:${two(date.getSeconds())}`;
}

export interface ClockState {
  /** The moment on the timeline when `anchor` was taken. */
  at: number;
  /** `Date.now()` of that moment. */
  anchor: number;
  speed: number;
  playing: boolean;
  /** Grows with every jump: a frame then rebuilds what happened up to there. */
  seek: number;
}

export function momentOf(clock: ClockState, now = Date.now()): number {
  return clock.playing ? clock.at + (now - clock.anchor) * clock.speed : clock.at;
}

/** The scrubber has more room around the midnights: [moment, position of 0..1000]. */
const SCALE: ReadonlyArray<readonly [number, number]> = [
  [-10 * HOUR, 0],
  [-2 * HOUR - MINUTE, 100],
  [-2 * HOUR + 2 * MINUTE, 200],
  [-HOUR, 260],
  [-MINUTE, 380],
  [MINUTE, 520],
  [15 * MINUTE, 620],
  [HOUR - MINUTE, 700],
  [HOUR + 2 * MINUTE, 780],
  [8 * HOUR - MINUTE, 880],
  [8 * HOUR + 40 * MINUTE, 1000]
];

export const TIMELINE_START = -10 * HOUR;
export const TIMELINE_END = 8 * HOUR + 40 * MINUTE;

function convert(value: number, from: 0 | 1): number {
  const to = from === 0 ? 1 : 0;
  let previous = SCALE[0] ?? [0, 0];
  for (const next of SCALE) {
    if (value <= next[from]) {
      const span = next[from] - previous[from];
      const part = span ? Math.max(0, value - previous[from]) / span : 0;
      return previous[to] + part * (next[to] - previous[to]);
    }
    previous = next;
  }
  return previous[to];
}

export const sliderOf = (t: number): number => Math.round(convert(t, 0));
export const momentAt = (position: number): number => Math.round(convert(position, 1) / SECOND) * SECOND;

export const JUMPS: ReadonlyArray<{ id: string; label: string; t: number }> = [
  { id: 'day', label: '31 декабря днём', t: -10 * HOUR },
  { id: 'sasha', label: 'Полночь у Саши', t: -2 * HOUR - 8 * SECOND },
  { id: 'hour', label: 'Последний час', t: -HOUR + 10 * SECOND },
  { id: 'ten', label: 'Последние 10 секунд', t: -10 * SECOND },
  { id: 'midnight', label: '00:00', t: SECOND },
  { id: 'banner', label: 'Плашка', t: 12 * SECOND },
  { id: 'hat', label: 'Шапка пришла', t: 42 * SECOND },
  { id: 'late', label: 'Зашли в голос позже', t: 20 * MINUTE + 45 * SECOND },
  { id: 'vera', label: 'Полночь у Веры', t: HOUR - 8 * SECOND },
  { id: 'morning', label: 'После 8:00', t: 8 * HOUR + 31 * MINUTE }
];
