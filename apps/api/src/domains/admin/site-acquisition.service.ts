import type { Kysely } from 'kysely';
import {
  MAX_METRICS_DAYS,
  SITE_ANALYTICS_SOURCES,
  type AcquisitionReport,
  type MetricsRange
} from '@voiceroom/shared/contracts/metrics';
import type { StaffCheck } from '../staff/staff-check.ts';
import type { Database } from '../../platform/db/kysely.ts';
import { calendarDay, moscowDay, moscowMidnight } from './metrics-calendar.policy.ts';
import { acquisitionSeries } from './metrics-daily-series.policy.ts';
import { reportDays } from './metrics-range.policy.ts';
import {
  readAcquisition,
  readAcquisitionCoverage,
  readCollectionTransitions,
  type AcquisitionDatabase
} from './site-acquisition.repository.ts';

export function createSiteAcquisitionService(
  staff: StaffCheck,
  database: () => Kysely<AcquisitionDatabase> | null,
  metricsDatabase: () => Database,
  now = Date.now
) {
  return async (actor: string, query: MetricsRange): Promise<AcquisitionReport | null> => {
    if (!(await staff.can(actor, 'stats.view'))) return null;
    const asOf = new Date(now());
    const { from, to, start, end } = reportDays(query, asOf, 30, MAX_METRICS_DAYS);
    const unavailable = { ok: true, available: false } as const;
    const db = database();
    if (!db) return unavailable;
    try {
      const coverage = await readAcquisitionCoverage(db);
      if (!coverage || to < coverage.tracking_since) return unavailable;
      const rows = await readAcquisition(db, from < coverage.tracking_since ? coverage.tracking_since : from, to);
      if (!rows.length) return unavailable;
      const observedDays = new Set(rows.map(({ moscow_day }) => calendarDay(moscow_day)));
      const through = new Date(Math.min(moscowMidnight(end + 1), +asOf));
      const transitions = await readCollectionTransitions(metricsDatabase(), new Date(moscowMidnight(start)), through);
      const fullDays = [...observedDays].filter((day) => {
        const midnight = moscowMidnight(day);
        const nextMidnight = moscowMidnight(day + 1);
        return transitions.some(
          ({ at, enabled }, index) =>
            enabled && +at <= midnight && +(transitions[index + 1]?.at ?? through) >= nextMidnight
        );
      }).length;
      const count = (key: Exclude<keyof (typeof rows)[number], 'source' | 'day' | 'moscow_day'>) =>
        rows.reduce((total, row) => total + Number(row[key] ?? 0), 0);
      const hasCreateRoom = rows[0]?.create_room_clicks !== undefined;
      const visits = count('visits');
      const click = (clicks: number, clickedVisits: number) => ({
        clicks,
        visits: clickedVisits,
        rate: visits ? clickedVisits / visits : null
      });
      return {
        ok: true,
        available: true,
        from,
        to,
        trackingSince: coverage.tracking_since,
        coveredDays: observedDays.size,
        partial: fullDays < end - start + 1,
        provisional: end === moscowDay(asOf.getTime()),
        pageviews: count('pageviews'),
        visits,
        days: acquisitionSeries(rows, start, end),
        sources: SITE_ANALYTICS_SOURCES.map((source) => ({
          source,
          visits: rows.reduce((total, row) => total + (row.source === source ? Number(row.visits) : 0), 0)
        })),
        download: click(count('download_clicks'), count('download_visits')),
        openInBrowser: click(count('browser_clicks'), count('browser_visits')),
        ...(hasCreateRoom && { createRoom: click(count('create_room_clicks'), count('create_room_visits')) })
      };
    } catch {
      return unavailable;
    }
  };
}
