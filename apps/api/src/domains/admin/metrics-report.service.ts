import { MAX_METRICS_DAYS, type MetricsRange } from '@voiceroom/shared/contracts/metrics';
import type { Database } from '../../platform/db/kysely.ts';
import type { StaffCheck } from '../staff/staff-check.ts';
import { reportDays } from './metrics-range.policy.ts';
import { readMetricsReport } from './metrics-report.repository.ts';

export function createMetricsReportService({
  database,
  staff,
  now = Date.now
}: {
  database: () => Database;
  staff: StaffCheck;
  now?: () => number;
}) {
  async function report(actor: string, query: MetricsRange) {
    if (!(await staff.can(actor, 'stats.view'))) return null;
    const asOf = new Date(now());
    return readMetricsReport(database(), reportDays(query, asOf, 30, MAX_METRICS_DAYS), asOf);
  }
  return { report };
}
