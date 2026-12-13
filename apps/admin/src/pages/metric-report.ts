import type {
  MeaningfulAction,
  MetricsCoverage,
  MetricsGroups,
  EntrySource
} from '@voiceroom/shared/contracts/metrics';
import { moscowDay, productQuery, toInputValue, type RangePreset, type TimeRange } from '../time-range.ts';

const DAY = 86_400_000;

export function metricsQuery(range: TimeRange, presets: readonly RangePreset[], now: number, maxDays: number) {
  const { from, to } =
    range.kind === 'custom'
      ? { from: toInputValue(range.from, false), to: toInputValue(range.to, false) }
      : productQuery(range, presets, now);
  const end = Date.parse(`${to}T00:00:00+03:00`);
  const earliest = moscowDay(end - (maxDays - 1) * DAY);
  return { from: from < earliest ? earliest : from, to };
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
