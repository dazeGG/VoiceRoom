import type {
  MeaningfulAction,
  MetricsCoverage,
  MetricsGroups,
  EntrySource
} from '@voiceroom/shared/contracts/metrics';
import {
  previousProductQuery,
  productQuery,
  shiftDay,
  type DayQuery,
  type RangePreset,
  type TimeRange
} from '../time-range.ts';

/** A report covers at most `maxDays` days; an earlier start is moved up to the earliest day it can have. */
function clampDays({ from, to }: DayQuery, maxDays: number): DayQuery {
  const earliest = shiftDay(to, 1 - maxDays);
  return { from: from < earliest ? earliest : from, to };
}

export function metricsQuery(range: TimeRange, presets: readonly RangePreset[], now: number, maxDays: number) {
  return clampDays(productQuery(range, presets, now), maxDays);
}

/** The days of the period right before the range, or null when there is none. */
export function previousMetricsQuery(range: TimeRange, presets: readonly RangePreset[], now: number, maxDays: number) {
  const before = previousProductQuery(range, presets, now);
  return before && clampDays(before, maxDays);
}

export const GROUP_LABELS: Record<keyof MetricsGroups['roomKinds'], string> = {
  static_main: 'Постоянные',
  temporary_main: 'Временные',
  widget: 'Виджеты',
  unknown: 'Тип неизвестен'
};

export const ACTION_LABELS: Record<MeaningfulAction, string> = {
  voice: 'Голос от 60 секунд',
  message: 'Сообщения',
  reaction: 'Реакции',
  call_placed: 'Исходящие звонки',
  call_answered: 'Принятые звонки',
  room_created: 'Создания комнат'
};

export const SOURCE_LABELS: Record<EntrySource, string> = {
  invite: 'Приглашение',
  public_site_cta: 'Кнопка на сайте',
  desktop: 'Приложение',
  direct: 'Прямой вход',
  campaign: 'Кампания',
  unknown: 'Источник неизвестен'
};

const moscowClock = new Intl.DateTimeFormat('ru-RU', {
  timeZone: 'Europe/Moscow',
  day: 'numeric',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit'
});
export const moscowMoment = (at: string) => moscowClock.format(Date.parse(at));

export const hasCoverage = (coverage: MetricsCoverage) => coverage.observedFrom !== null;

export function coverageText(coverage: MetricsCoverage): string {
  if (!coverage.observedFrom || !coverage.observedThrough) return 'Нет данных';
  return [
    coverage.provisional ? 'Предварительно' : '',
    coverage.partial ? 'Неполный учёт' : '',
    coverage.partial
      ? `Учтено с ${moscowMoment(coverage.observedFrom)} по ${moscowMoment(coverage.observedThrough)} МСК`
      : '',
    coverage.sources?.calls === 'approximate' ? 'Принятия старых звонков оценены по подключению' : '',
    coverage.late_records ? `Поздних записей: ${coverage.late_records}` : ''
  ]
    .filter(Boolean)
    .join(' · ');
}
