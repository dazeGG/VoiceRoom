import type { AcquisitionReport } from '@voiceroom/shared/contracts/metrics';
import type { ExplorerMetric } from '../../charts/metric-explorer.ts';
import { formatCount, formatShare } from '../../format.ts';
import { fullyObserved } from './acquisition-days.ts';

export type SiteReport = Extract<AcquisitionReport, { available: true }>;
export type SiteDay = NonNullable<SiteReport['days']>[number];
export type SiteKey = 'pageviews' | 'visits' | 'downloadClicks' | 'browserClicks' | 'createRoomClicks';

export const SITE_CREATE_ROOM = 'Нажали «Создать комнату»';
export const SITE_OPEN_BROWSER = 'Нажали «Открыть в браузере» на странице загрузки';
export const SITE_DOWNLOAD = 'Нажали «Скачать» на странице загрузки';

const rate = (value: number | null) => (value === null ? '—' : formatShare(value, 1));

/** Visits with the click against all visits, in words: «2 из 4 визитов, 50%». */
export const clickShare = (click: SiteReport['download'], visits: number) =>
  `${formatCount(click.visits)} из ${formatCount(visits)} визитов, ${rate(click.rate)}`;

/**
 * One daily series of the site report. The earlier period is set beside it only when every one of its dates was
 * observed and it has as many as this one; otherwise there is no comparison, never a comparison with zeros.
 */
export function siteSeries(
  report: SiteReport,
  before: AcquisitionReport | null,
  key: SiteKey
): Pick<ExplorerMetric, 'current' | 'previous'> | null {
  if (!report.days) return null;
  const current = report.days.map((day) => day[key] ?? null);
  const earlier = before?.available ? before.days?.map((day) => day[key] ?? null) : undefined;
  const comparable = fullyObserved(earlier) && earlier.length === current.length;
  return { current, previous: comparable ? earlier : undefined };
}

export function siteMetrics(report: SiteReport, before: AcquisitionReport | null): ExplorerMetric[] | null {
  const define = (id: string, label: string, key: SiteKey, what: string): ExplorerMetric | null => {
    const series = siteSeries(report, before, key);
    return series && { id, label, ...series, mode: 'sum', format: formatCount, what };
  };
  const metrics = [
    define(
      'visits',
      'Визиты',
      'visits',
      'Заходы на публичный сайт без cookie и личных данных. Новый визит начинается со сменой часа по Москве и после получаса простоя.'
    ),
    define('pageviews', 'Просмотры страниц', 'pageviews', 'Открытые страницы публичного сайта.'),
    ...(report.createRoom
      ? [
          define(
            'create-room',
            SITE_CREATE_ROOM,
            'createRoomClicks',
            `Переходы к созданию комнаты с публичных страниц, включая кнопку «Показать экран». Визиты с нажатием: ${clickShare(report.createRoom, report.visits)}.`
          )
        ]
      : []),
    define(
      'browser',
      SITE_OPEN_BROWSER,
      'browserClicks',
      `Нажатия кнопки «Открыть в браузере» на странице загрузки. Визиты с нажатием: ${clickShare(report.openInBrowser, report.visits)}.`
    ),
    define(
      'download',
      SITE_DOWNLOAD,
      'downloadClicks',
      `Нажатия кнопки скачивания на странице загрузки: это не сама загрузка файла и не первый запуск. Визиты с нажатием: ${clickShare(report.download, report.visits)}.`
    )
  ];
  return metrics.every((metric) => metric !== null) ? metrics : null;
}
