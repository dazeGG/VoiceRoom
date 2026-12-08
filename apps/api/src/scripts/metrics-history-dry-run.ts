import { readDatabaseConfig } from '../app/config.ts';
import { createMetricsHistoryService } from '../domains/admin/metrics-history.service.ts';
import { createDbPool } from '../platform/db/pool.ts';

async function main() {
  const args = process.argv.slice(2);
  const timestamp = args[1] ?? '';
  const cutoff = args.length === 0 ? undefined : new Date(timestamp);
  if (
    cutoff &&
    (args.length !== 2 ||
      args[0] !== '--cutoff' ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(timestamp) ||
      !Number.isFinite(cutoff.getTime()))
  ) {
    throw new Error('Expected an optional --cutoff <ISO 8601 timestamp with timezone>');
  }
  const { url } = readDatabaseConfig();
  const pool = createDbPool({ databaseUrl: url, max: 1 });
  try {
    const report = await createMetricsHistoryService({ pool }).dryRun(cutoff);
    console.log(JSON.stringify(report, null, 2));
  } finally {
    await pool.end();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : 'Metrics history dry run failed');
  process.exitCode = 1;
});
