import type { MetricsRange } from '@voiceroom/shared/contracts/metrics';
import { DomainError } from '../../platform/http/domain-error.ts';
import { calendarDate, calendarDay, moscowDay } from './metrics-calendar.policy.ts';

export function reportDays(query: MetricsRange, asOf: Date, defaultDays: number, maxDays: number) {
  const today = moscowDay(asOf.getTime());
  const end = query.to === undefined ? today : calendarDay(query.to);
  const start = query.from === undefined ? end - defaultDays + 1 : calendarDay(query.from);
  if (
    !Number.isFinite(start) ||
    !Number.isFinite(end) ||
    (query.from !== undefined && calendarDate(start) !== query.from) ||
    (query.to !== undefined && calendarDate(end) !== query.to) ||
    start < calendarDay('0001-01-01') ||
    start > end ||
    end > today ||
    end - start >= maxDays
  ) {
    throw new DomainError('invalid_request', 400, 'Invalid Moscow date range');
  }
  return { start, end, from: calendarDate(start), to: calendarDate(end) };
}
