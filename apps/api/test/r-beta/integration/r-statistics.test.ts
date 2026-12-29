// VoiceRoom R's reports after R_STATISTICS_KEEP_DAYS: the maintenance sweep
// turns them into totals without ids, with rare hardware unnamed; and the
// migration rolls back and applies again.

import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { R_STATISTICS_KEEP_DAYS } from '@voiceroom/shared/contracts/r-beta';
import { apiMaintenanceTasks, type ApiMaintenanceDeps } from '../../../src/app/maintenance-tasks.ts';
import { createRStatisticsRepository } from '../../../src/domains/r-beta/r-statistics.repository.ts';
import { runMigrations } from '../../../src/lib/migrate.ts';
import { kyselyOn } from '../../../src/platform/db/kysely.ts';
import { createTestDatabase } from '../../db-harness.ts';
import { fake } from '../../fakes/index.ts';
import { rollBackThrough } from '../../migration-steps.ts';
import { report } from './r-fixtures.ts';

const SILENT = { log() {}, info() {}, warn() {}, error() {} };
const skip = !process.env.TEST_DATABASE_URL;
const NOW = Date.parse('2027-06-01T12:00:00Z');
const daysAgo = (days: number) => new Date(NOW - days * 86_400_000).toISOString().slice(0, 10);

test('old reports become daily totals once, and rare hardware is folded as other', { skip }, async (t) => {
  const { cleanup, pool } = await createTestDatabase(t);
  t.after(cleanup);
  const repository = createRStatisticsRepository(kyselyOn(pool));
  const day = daysAgo(R_STATISTICS_KEEP_DAYS);
  const save = (changes: Parameters<typeof report>[0]) => repository.save(report({ day, ...changes }), day);
  for (const cpuMedian of [1, 2, 9])
    await save({
      gpus: ['B GPU', 'A GPU'],
      voice: { minutes: 10, cpuMedian, cpuP95: cpuMedian * 2, memoryMedianMb: 100 * cpuMedian }
    });
  await save({ cpu: { name: 'Rare CPU', threads: 4 }, voice: undefined });
  await save({
    cpu: { name: 'Rarer CPU', threads: 4 },
    voice: undefined,
    stream: { minutes: 5, cpuMedian: 7, cpuP95: 8, memoryMedianMb: 200 }
  });
  // Three reports of one id on three days are still one computer each day.
  const id = randomUUID();
  await save({ id, cpu: { name: 'Lone CPU', threads: 4 }, app: '2.0.0' });
  const kept = report({ day: daysAgo(R_STATISTICS_KEEP_DAYS - 1) });
  await repository.save(kept, day);

  const [task] = apiMaintenanceTasks(
    fake<ApiMaintenanceDeps>({
      now: () => NOW,
      rStatistics: () => repository,
      retention: { intervalMs: 0, keepDeletedMs: 0 }
    })
  ).filter((one) => one.name === 'r_statistics_fold');
  await task?.run();
  await task?.run();

  const remaining = await pool.query<{ id: string }>('SELECT id FROM r_statistics_reports');
  assert.deepEqual(remaining.rows, [{ id: kept.id }]);
  const totals = await pool.query<Record<string, unknown>>(
    `SELECT app, cpu, gpus, reports, launches::int, unclean_ends::int, voice_reports, voice_minutes::int,
            voice_cpu_median, voice_cpu_p95, voice_memory_mb, stream_reports, stream_cpu_median
     FROM r_statistics_days ORDER BY app, cpu`
  );
  assert.deepEqual(totals.rows, [
    {
      app: '1.0.0',
      cpu: 'Common CPU',
      gpus: ['A GPU', 'B GPU'],
      reports: 3,
      launches: 6,
      unclean_ends: 3,
      voice_reports: 3,
      voice_minutes: 30,
      voice_cpu_median: 2,
      voice_cpu_p95: 4,
      voice_memory_mb: 200,
      stream_reports: 0,
      stream_cpu_median: null
    },
    {
      app: '1.0.0',
      cpu: 'other',
      gpus: [],
      reports: 2,
      launches: 4,
      unclean_ends: 2,
      voice_reports: 0,
      voice_minutes: 0,
      voice_cpu_median: null,
      voice_cpu_p95: null,
      voice_memory_mb: null,
      stream_reports: 1,
      stream_cpu_median: 7
    },
    {
      app: '2.0.0',
      cpu: 'other',
      gpus: [],
      reports: 1,
      launches: 2,
      unclean_ends: 1,
      voice_reports: 1,
      voice_minutes: 60,
      voice_cpu_median: 2,
      voice_cpu_p95: 5,
      voice_memory_mb: 100,
      stream_reports: 0,
      stream_cpu_median: null
    }
  ]);
  const columns = await pool.query<{ column_name: string }>(
    `SELECT column_name FROM information_schema.columns WHERE table_name = 'r_statistics_days'`
  );
  assert.ok(!columns.rows.some(({ column_name }) => column_name === 'id'));
});

test('the statistics tables roll back and apply again', { skip }, async (t) => {
  const { cleanup, databaseUrl, pool } = await createTestDatabase(t);
  t.after(cleanup);
  const tables = async () =>
    (
      await pool.query<{ reports: string | null; days: string | null }>(
        `SELECT to_regclass('r_statistics_reports')::text AS reports, to_regclass('r_statistics_days')::text AS days`
      )
    ).rows[0];

  await rollBackThrough(databaseUrl, '20261227100000_create_r_statistics');
  assert.deepEqual(await tables(), { reports: null, days: null });
  await runMigrations({ databaseUrl, logger: SILENT });
  assert.deepEqual(await tables(), { reports: 'r_statistics_reports', days: 'r_statistics_days' });
});
