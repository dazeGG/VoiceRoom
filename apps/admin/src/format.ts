// How the admin panel writes its numbers.

const integer = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 0 });
const oneDecimal = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 1 });

export function formatCount(value: number): string {
  return integer.format(value);
}

export function formatHours(value: number): string {
  return `${oneDecimal.format(value)} ч`;
}

export function formatPercent(value: number | null): string {
  return value === null ? '—' : `${oneDecimal.format(value)}%`;
}

/** A share (0 to 1) as a percent, written the same everywhere: «41%», no space. */
export function formatShare(share: number, maxDigits = 0): string {
  const factor = 10 ** maxDigits;
  return `${new Intl.NumberFormat('ru-RU', { maximumFractionDigits: maxDigits }).format(Math.round(share * 100 * factor) / factor)}%`;
}

export function formatBytes(value: number | null): string {
  if (value === null) return '—';
  const units = ['Б', 'КБ', 'МБ', 'ГБ', 'ТБ'];
  let size = value;
  let unit = 0;
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024;
    unit += 1;
  }
  return `${oneDecimal.format(size)} ${units[unit]}`;
}

export function formatMs(value: number | null): string {
  return value === null ? '—' : `${oneDecimal.format(value)} мс`;
}

/** '2026-10-15' → '15.10'. */
export function formatDay(day: string): string {
  const [, month, date] = day.split('-');
  return month && date ? `${date}.${month}` : day;
}

/** A sample's time: the clock for a day or less, the date with it for longer. */
export function formatSampleTime(at: number, withDate: boolean): string {
  return new Intl.DateTimeFormat('ru-RU', {
    ...(withDate ? { day: '2-digit', month: '2-digit' } : {}),
    hour: '2-digit',
    minute: '2-digit'
  }).format(at);
}

/** How long ago, roughly: "3 дн 4 ч", "5 ч 12 мин", "40 мин". */
export function formatSince(from: number, now: number): string {
  const minutes = Math.max(0, Math.floor((now - from) / 60_000));
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  if (days > 0) return `${days} дн ${hours} ч`;
  if (hours > 0) return `${hours} ч ${minutes % 60} мин`;
  return `${minutes} мин`;
}

const shortDate = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'short', year: 'numeric' });
const dateTime = new Intl.DateTimeFormat('ru-RU', {
  day: 'numeric',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit'
});

/** '15 окт. 2026 г.' */
export function formatDate(at: number): string {
  return shortDate.format(at);
}

/** '15 окт., 14:30' */
export function formatDateTime(at: number): string {
  return dateTime.format(at);
}

/** When someone was last seen, by calendar day: "сегодня", "вчера", "5 дн назад", or the date after two months. */
export function formatAgo(at: number, now: number): string {
  const startOfDay = (time: number) => new Date(time).setHours(0, 0, 0, 0);
  const days = Math.round((startOfDay(now) - startOfDay(at)) / (24 * 60 * 60 * 1000));
  if (days <= 0) return 'сегодня';
  if (days === 1) return 'вчера';
  if (days < 60) return `${days} дн назад`;
  return formatDate(at);
}

/** Voice time: "35 мин" under an hour, "2,5 ч" from there. */
export function formatMinutes(minutes: number): string {
  if (minutes <= 0) return '—';
  return minutes < 60 ? `${Math.round(minutes)} мин` : formatHours(minutes / 60);
}

/** One stay's length in whole minutes: "45 мин", "1 ч 25 мин", "2 ч"; under a minute "< 1 мин". */
export function formatDuration(ms: number): string {
  const minutes = Math.round(ms / 60_000);
  if (minutes < 1) return '< 1 мин';
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours === 0) return `${rest} мин`;
  return rest ? `${hours} ч ${rest} мин` : `${hours} ч`;
}

const clock = new Intl.DateTimeFormat('ru-RU', { hour: '2-digit', minute: '2-digit' });

/** '15 окт., 14:30 – 15:55', the end with its date only when it fell on another day. */
export function formatTimeSpan(from: number, to: number): string {
  const sameDay = new Date(from).toDateString() === new Date(to).toDateString();
  return `${formatDateTime(from)} – ${sameDay ? clock.format(to) : formatDateTime(to)}`;
}

const numericDate = new Intl.DateTimeFormat('ru-RU', { day: '2-digit', month: '2-digit', year: 'numeric' });

/** '15.10.2026' */
export function formatNumericDate(at: number): string {
  return numericDate.format(at);
}

/** The Russian word for a count: plural(2, ['звонок', 'звонка', 'звонков']) is 'звонка'. */
export function plural(count: number, [one, few, many]: readonly [string, string, string]): string {
  const tens = Math.abs(count) % 100;
  const units = tens % 10;
  if (tens >= 11 && tens <= 14) return many;
  if (units === 1) return one;
  if (units >= 2 && units <= 4) return few;
  return many;
}

/** '4 человека', '1 человек', '12 человек'. */
export function formatPeople(count: number): string {
  return `${formatCount(count)} ${plural(count, ['человек', 'человека', 'человек'])}`;
}

/** '14:30' */
export function formatClock(at: number): string {
  return clock.format(at);
}

const dayMonth = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'long' });

/** A day in a tight row: 'сегодня', 'вчера', or '20 октября'. */
export function formatShortDay(at: number, now: number): string {
  const startOfDay = (time: number) => new Date(time).setHours(0, 0, 0, 0);
  const days = Math.round((startOfDay(now) - startOfDay(at)) / (24 * 60 * 60 * 1000));
  if (days === 0) return 'сегодня';
  return days === 1 ? 'вчера' : dayMonth.format(at);
}

/** A day's heading: 'Сегодня, 22 октября', 'Вчера, 21 октября', or '20 октября'. */
export function formatDayHeading(at: number, now: number): string {
  const startOfDay = (time: number) => new Date(time).setHours(0, 0, 0, 0);
  const days = Math.round((startOfDay(now) - startOfDay(at)) / (24 * 60 * 60 * 1000));
  const date = dayMonth.format(at);
  if (days === 0) return `Сегодня, ${date}`;
  if (days === 1) return `Вчера, ${date}`;
  return date;
}
