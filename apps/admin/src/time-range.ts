// The span an admin chart shows: one of the ready-made "last …" choices, or
// the administrator's own from–to. Product charts count Moscow days; server
// charts count moments.

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

export type TimeRange = { kind: 'preset'; id: string } | { kind: 'custom'; from: number; to: number };

export interface RangePreset {
  id: string;
  label: string;
  /** The label on the row of choices, where room is short. */
  short: string;
  /** How far back from now; null is "from the very beginning". */
  spanMs: number | null;
}

export const PRODUCT_PRESETS: readonly RangePreset[] = [
  { id: '7d', label: 'Последние 7 дней', short: '7 дней', spanMs: 7 * DAY },
  { id: '14d', label: 'Последние 14 дней', short: '14 дней', spanMs: 14 * DAY },
  { id: '30d', label: 'Последние 30 дней', short: '30 дней', spanMs: 30 * DAY },
  { id: '90d', label: 'Последние 90 дней', short: '90 дней', spanMs: 90 * DAY },
  { id: '180d', label: 'Последние полгода', short: 'Полгода', spanMs: 180 * DAY },
  { id: '365d', label: 'Последний год', short: 'Год', spanMs: 365 * DAY },
  { id: 'all', label: 'Всё время', short: 'Всё время', spanMs: null }
];

export const SYSTEM_PRESETS: readonly RangePreset[] = [
  { id: '1h', label: 'Последний час', short: '1 ч', spanMs: HOUR },
  { id: '3h', label: 'Последние 3 часа', short: '3 ч', spanMs: 3 * HOUR },
  { id: '6h', label: 'Последние 6 часов', short: '6 ч', spanMs: 6 * HOUR },
  { id: '12h', label: 'Последние 12 часов', short: '12 ч', spanMs: 12 * HOUR },
  { id: '24h', label: 'Последние сутки', short: 'Сутки', spanMs: DAY },
  { id: '2d', label: 'Последние 2 дня', short: '2 дня', spanMs: 2 * DAY },
  { id: '7d', label: 'Последние 7 дней', short: '7 дней', spanMs: 7 * DAY },
  { id: '30d', label: 'Последние 30 дней', short: '30 дней', spanMs: 30 * DAY }
];

/**
 * The range of moments of the same length that ends where this one begins, to set beside it; null for a preset
 * without a span. Product ranges of whole days use `previousProductQuery`, which counts Moscow days.
 */
export function previousRange(range: TimeRange, presets: readonly RangePreset[], now: number): TimeRange | null {
  if (range.kind === 'custom') {
    if (!(range.to >= range.from)) return null;
    return { kind: 'custom', from: range.from - (range.to - range.from), to: range.from };
  }
  const spanMs = presets.find((item) => item.id === range.id)?.spanMs ?? null;
  if (spanMs === null) return null;
  return { kind: 'custom', from: now - 2 * spanMs, to: now - spanMs };
}

const moscowDate = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Europe/Moscow',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit'
});

/** The Moscow day of a moment, 'YYYY-MM-DD': product days are Moscow days. */
export function moscowDay(at: number): string {
  return moscowDate.format(at);
}

const DAY_NUMBER = (day: string) => Math.round(Date.parse(`${day}T00:00:00Z`) / DAY);

/** A 'YYYY-MM-DD' day moved by whole calendar days; no clock, no zone. */
export function shiftDay(day: string, count: number): string {
  return new Date((DAY_NUMBER(day) + count) * DAY).toISOString().slice(0, 10);
}

export interface DayQuery {
  from: string;
  to: string;
}

/**
 * The product days a range asks for; the server clamps them to what exists. A preset ends on today's Moscow day.
 * A custom range holds the dates the administrator typed (local noon), so they are read in local time, not Moscow's.
 */
export function productQuery(range: TimeRange, presets: readonly RangePreset[], now: number): DayQuery {
  if (range.kind === 'custom') return { from: toInputValue(range.from, false), to: toInputValue(range.to, false) };
  const preset = presets.find((item) => item.id === range.id);
  const today = moscowDay(now);
  if (!preset || preset.spanMs === null) return { from: '2000-01-01', to: today };
  // "Last 7 days" is today and the six before it.
  return { from: shiftDay(today, 1 - Math.round(preset.spanMs / DAY)), to: today };
}

/**
 * The days right before a product range, as many as it has, ending the day before it starts: calendar
 * arithmetic on day keys, so no browser zone can move it. Null for «Всё время» and for a range turned backwards.
 */
export function previousProductQuery(range: TimeRange, presets: readonly RangePreset[], now: number): DayQuery | null {
  if (range.kind === 'preset' && presets.find((item) => item.id === range.id)?.spanMs == null) return null;
  const { from, to } = productQuery(range, presets, now);
  const days = DAY_NUMBER(to) - DAY_NUMBER(from) + 1;
  if (days < 1) return null;
  return { from: shiftDay(from, -days), to: shiftDay(from, -1) };
}

/** The moments a server range asks for. */
export function systemQuery(range: TimeRange, presets: readonly RangePreset[], now: number) {
  if (range.kind === 'custom') return { from: String(range.from), to: String(range.to) };
  const spanMs = presets.find((item) => item.id === range.id)?.spanMs ?? DAY;
  return { from: String(now - spanMs), to: String(now) };
}

const dateLabel = new Intl.DateTimeFormat('ru-RU', { day: '2-digit', month: '2-digit', year: 'numeric' });
const timeLabel = new Intl.DateTimeFormat('ru-RU', {
  day: '2-digit',
  month: '2-digit',
  hour: '2-digit',
  minute: '2-digit'
});

export function rangeLabel(range: TimeRange, presets: readonly RangePreset[], withTime: boolean): string {
  if (range.kind === 'preset') return presets.find((item) => item.id === range.id)?.label ?? range.id;
  const format = withTime ? timeLabel : dateLabel;
  return `${format.format(range.from)} — ${format.format(range.to)}`;
}

const pad = (value: number) => String(value).padStart(2, '0');

/** A moment as an <input type="date"> or "datetime-local"> value, in local time. */
export function toInputValue(at: number, withTime: boolean): string {
  const date = new Date(at);
  const day = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  return withTime ? `${day}T${pad(date.getHours())}:${pad(date.getMinutes())}` : day;
}

/** An input's value back to a moment (local time), or null when it is not one. */
export function fromInputValue(value: string, withTime: boolean): number | null {
  if (!value) return null;
  const at = withTime ? new Date(value).getTime() : new Date(`${value}T12:00`).getTime();
  return Number.isFinite(at) ? at : null;
}
