import type { DesktopAdoptionReport } from '@voiceroom/shared/contracts/desktop-telemetry';
import { MAX_METRICS_DAYS, type MetricsRange } from '@voiceroom/shared/contracts/metrics';
import type { Database } from '../../platform/db/kysely.ts';
import type { DesktopReleaseService } from '../ops/desktop-release.service.ts';
import type { StaffCheck } from '../staff/staff-check.ts';
import { calendarDate, moscowDay, moscowMidnight } from './metrics-calendar.policy.ts';
import { desktopSeries } from './metrics-daily-series.policy.ts';
import { DESKTOP_WINDOW_MS, desktopGuard, readDesktopDays } from './metrics-desktop-history.repository.ts';
import { reportDays } from './metrics-range.policy.ts';
import type { createSiteAcquisitionService } from './site-acquisition.service.ts';

async function lifecycleReport(db: Database, start: number, end: number, asOf: Date) {
  return db
    .transaction()
    .setIsolationLevel('repeatable read')
    .setAccessMode('read only')
    .execute(async (trx) => {
      const guard = await desktopGuard(trx);
      if (!guard.capture_started_at || guard.capture_started_at > asOf) return null;
      const first = moscowDay(+guard.capture_started_at);
      if (end < first) return null;
      const rows = await readDesktopDays(trx, Math.max(first, start), end, asOf, guard.detail_before);
      const sum = (
        field: 'first_launches' | 'launches' | 'version_updates' | 'mature' | 'activated' | 'used' | 'late_records'
      ) => rows.reduce((total, row) => total + Number(row[field] ?? 0), 0);
      const lateRecords = sum('late_records');
      return {
        trackingSince: calendarDate(first),
        partial: moscowMidnight(start) < +guard.capture_started_at || lateRecords > 0,
        provisional: moscowMidnight(end + 1) + DESKTOP_WINDOW_MS > +asOf,
        lateRecords,
        firstLaunches: sum('first_launches'),
        launches: sum('launches'),
        versionUpdates: sum('version_updates'),
        days: desktopSeries(rows, first, start, end),
        matureInstallations: sum('mature'),
        activatedWithin30Days: sum('activated'),
        usedWithin30Days: sum('used')
      };
    });
}

export function createMetricsDesktopService(deps: {
  staff: StaffCheck;
  database(): Database | null;
  acquisition: ReturnType<typeof createSiteAcquisitionService>;
  release: Pick<DesktopReleaseService, 'latest'>;
  now?: () => number;
}) {
  return async (actor: string, query: MetricsRange): Promise<DesktopAdoptionReport | null> => {
    if (!(await deps.staff.can(actor, 'stats.view'))) return null;
    const asOf = new Date(deps.now?.() ?? Date.now());
    const { from, to, start, end } = reportDays(query, asOf, 30, MAX_METRICS_DAYS);
    const db = deps.database();
    const [acquisition, release, lifecycle] = await Promise.all([
      deps.acquisition(actor, { from, to }),
      deps.release.latest(),
      db ? lifecycleReport(db, start, end, asOf) : null
    ]);
    return {
      ok: true,
      from,
      to,
      siteDownloadClicks: acquisition?.available ? acquisition.download.clicks : null,
      assetDownloads:
        release.status === 'ok' && release.release.version && release.release.assetDownloads !== null
          ? { version: release.release.version, count: release.release.assetDownloads }
          : null,
      lifecycle
    };
  };
}
