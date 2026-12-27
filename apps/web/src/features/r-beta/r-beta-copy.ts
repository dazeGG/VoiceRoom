import { formatNumber, getLocale, t } from '@/shared/i18n';
import type { Mode } from './r-beta';

/** Russian says «в 4 раза» but «в 5 раз»; fractions take «раза» too. */
function fewTimes(times: number): boolean {
  const category = new Intl.PluralRules('ru').select(times);
  return getLocale() === 'ru' ? category === 'few' || category === 'other' : times !== 1;
}

export function timesLess(times: number): string {
  const p0 = formatNumber(times);
  return fewTimes(times) ? t('В {p0} раза', { p0 }) : t('В {p0} раз', { p0 });
}

export function tagline(mode: Mode, times: number): string {
  const p0 = formatNumber(times);
  if (mode === 'stream') {
    return fewTimes(times)
      ? t('Стримы в {p0} раза легче для процессора', { p0 })
      : t('Стримы в {p0} раз легче для процессора', { p0 });
  }
  return fewTimes(times)
    ? t('Звонки в {p0} раза легче для процессора', { p0 })
    : t('Звонки в {p0} раз легче для процессора', { p0 });
}

/** «47 мин», «1 ч 24 мин», «6 ч»: never less than a minute. */
export function minutesText(total: number): string {
  const minutes = Math.max(0, Math.floor(total));
  const hours = Math.floor(minutes / 60);
  if (!hours) return t('{p0} мин', { p0: minutes });
  return minutes % 60 ? t('{p0} ч {p1} мин', { p0: hours, p1: minutes % 60 }) : t('{p0} ч', { p0: hours });
}

export function percentText(value: number): string {
  return t('{p0} %', { p0: formatNumber(value) });
}

export function megabytesText(value: number): string {
  return t('{p0} МБ', { p0: formatNumber(value) });
}
