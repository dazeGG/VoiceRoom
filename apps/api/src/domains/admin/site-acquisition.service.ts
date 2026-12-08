import type { Kysely } from 'kysely';
import {
  MAX_METRICS_DAYS,
  SITE_ANALYTICS_SOURCES,
  type AcquisitionReport,
  type MetricsRange
} from '@voiceroom/shared/contracts/metrics';
import type { StaffCheck } from '../staff/staff-check.ts';
import { moscowDay } from './metrics-calendar.policy.ts';
import { reportDays } from './metrics-range.policy.ts';
import { readAcquisition, readAcquisitionCoverage, type AcquisitionDatabase } from './site-acquisition.repository.ts';

export function createSiteAcquisitionService(
  staff: StaffCheck,
  database: () => Kysely<AcquisitionDatabase> | null,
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
      // An accepted event is evidence of collection on that Moscow date.
      // Frozen aggregates retain the same evidence after raw detail expires.
      const coveredDays = new Set(rows.map(({ moscow_day }) => moscow_day)).size;
      const count = (
        key: 'pageviews' | 'visits' | 'download_clicks' | 'download_visits' | 'browser_clicks' | 'browser_visits'
      ) => rows.reduce((total, row) => total + Number(row[key]), 0);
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
        coveredDays,
        partial: coveredDays < end - start + 1,
        provisional: end === moscowDay(asOf.getTime()),
        pageviews: count('pageviews'),
        visits,
        sources: SITE_ANALYTICS_SOURCES.map((source) => ({
          source,
          visits: rows.reduce((total, row) => total + (row.source === source ? Number(row.visits) : 0), 0)
        })),
        download: click(count('download_clicks'), count('download_visits')),
        openInBrowser: click(count('browser_clicks'), count('browser_visits'))
      };
    } catch {
      return unavailable;
    }
  };
}
