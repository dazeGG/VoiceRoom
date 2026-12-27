// VoiceRoom R's reports of a range of days, for the staff summary. Read only;
// domains/r-beta writes them.

import { sql } from 'kysely';
import type { RStatisticsReport } from '@voiceroom/shared/contracts/r-beta';
import type { Database } from '../../platform/db/kysely.ts';

export type StoredRReport = { id: string; report: Omit<RStatisticsReport, 'id' | 'day'> };

export async function readRReports(db: Database, from: string, to: string): Promise<StoredRReport[]> {
  return (
    db
      .selectFrom('r_statistics_reports')
      // Only reports that passed the contract are stored.
      .select(['id', sql<StoredRReport['report']>`report`.as('report')])
      .where(sql<boolean>`day BETWEEN ${from}::date AND ${to}::date`)
      .execute()
  );
}
