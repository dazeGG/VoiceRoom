import { MAX_METRICS_DAYS, type MetricsRange, type MetricsReport } from '@voiceroom/shared/contracts/metrics';
import type { Database } from '../../platform/db/kysely.ts';
import type { StaffCheck } from '../staff/staff-check.ts';
import { reportDays } from './metrics-range.policy.ts';
import type { ReportGate } from './metrics-report-gate.service.ts';
import { readMetricsReport } from './metrics-report.repository.ts';

export function createMetricsReportService({
  database,
  staff,
  gate = (_key, build) => build(),
  now = Date.now
}: {
  database: () => Database;
  staff: StaffCheck;
  /** Limits how many reports run at once; the app always sets it. */
  gate?: ReportGate<MetricsReport>;
  now?: () => number;
}) {
  async function report(actor: string, query: MetricsRange) {
    if (!(await staff.can(actor, 'stats.view'))) return null;
    const days = reportDays(query, new Date(now()), 30, MAX_METRICS_DAYS);
    // A report can wait for its turn, so the moment it describes is taken when it starts.
    return gate(`${days.from}/${days.to}`, () => readMetricsReport(database(), days, new Date(now())));
  }
  return { report };
}
