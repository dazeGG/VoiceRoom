// The only writer of VoiceRoom R's statistics. Nothing here ever sees an
// account, a session or an address.

import { sql } from 'kysely';
import type { RStatisticsReport } from '@voiceroom/shared/contracts/r-beta';
import type { Database } from '../../platform/db/kysely.ts';

/** A hardware combination seen from fewer ids in a day is folded as 'other'. */
const RARE_BELOW_IDS = 3;

export function createRStatisticsRepository(db: Database) {
  /** A later report about the same id and day replaces the earlier one. */
  async function save(report: RStatisticsReport, received: string): Promise<void> {
    const { id, day, ...facts } = report;
    const row = { received, report: JSON.stringify(facts) };
    await db
      .insertInto('r_statistics_reports')
      .values({ id, day, ...row })
      .onConflict((conflict) => conflict.columns(['id', 'day']).doUpdateSet(row))
      .execute();
  }

  /**
   * Deletes the reports about `through` and earlier days, adding them to the
   * totals in the same statement, so a report is counted exactly once. A day
   * takes no reports long before it is folded.
   */
  async function fold(through: string): Promise<void> {
    await sql`
      WITH gone AS (
        DELETE FROM r_statistics_reports WHERE day <= ${through}::date RETURNING day, report
      ), facts AS (
        SELECT day, report, report->>'app' AS app, report->'cpu'->>'name' AS cpu,
               ARRAY(SELECT jsonb_array_elements_text(report->'gpus') ORDER BY 1) AS gpus
        FROM gone
      ), counted AS (
        -- One row is one id's day, so the count of rows is the count of ids.
        SELECT *, count(*) OVER (PARTITION BY day, app, cpu, gpus) AS ids FROM facts
      ), named AS (
        SELECT day, app, report,
               CASE WHEN ids < ${RARE_BELOW_IDS} THEN 'other' ELSE cpu END AS cpu,
               CASE WHEN ids < ${RARE_BELOW_IDS} THEN '{}'::text[] ELSE gpus END AS gpus
        FROM counted
      )
      INSERT INTO r_statistics_days
      SELECT day, app, cpu, gpus,
             count(*),
             sum((report->>'launches')::int),
             sum((report->>'uncleanEnds')::int),
             sum((report->>'freezes')::int),
             sum((report->>'encoderFallbacks')::int),
             count(report->'voice'),
             coalesce(sum((report->'voice'->>'minutes')::int), 0),
             percentile_cont(0.5) WITHIN GROUP (ORDER BY (report->'voice'->>'cpuMedian')::float8),
             percentile_cont(0.5) WITHIN GROUP (ORDER BY (report->'voice'->>'cpuP95')::float8),
             percentile_cont(0.5) WITHIN GROUP (ORDER BY (report->'voice'->>'memoryMedianMb')::float8),
             count(report->'stream'),
             coalesce(sum((report->'stream'->>'minutes')::int), 0),
             percentile_cont(0.5) WITHIN GROUP (ORDER BY (report->'stream'->>'cpuMedian')::float8),
             percentile_cont(0.5) WITHIN GROUP (ORDER BY (report->'stream'->>'cpuP95')::float8),
             percentile_cont(0.5) WITHIN GROUP (ORDER BY (report->'stream'->>'memoryMedianMb')::float8)
      FROM named
      GROUP BY day, app, cpu, gpus
    `.execute(db);
  }

  return { save, fold };
}

export type RStatisticsRepository = ReturnType<typeof createRStatisticsRepository>;
