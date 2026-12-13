import { DesktopActivation } from '@voiceroom/shared/contracts/desktop-telemetry';
import { Value } from 'typebox/value';
import { readDatabaseConfig } from '../app/config.ts';
import { eraseDesktopMetrics } from '../domains/admin/metrics-desktop.repository.ts';
import { kyselyOn } from '../platform/db/kysely.ts';
import { createDbPool } from '../platform/db/pool.ts';

async function main() {
  const input = { installationId: process.argv[2]?.toLowerCase() };
  if (process.argv.length !== 3 || !Value.Check(DesktopActivation, input)) {
    console.error('Expected exactly one installation UUIDv4');
    process.exitCode = 1;
    return;
  }
  const { url } = readDatabaseConfig();
  const pool = createDbPool({ databaseUrl: url, max: 1 });
  try {
    const erased = await eraseDesktopMetrics(kyselyOn(pool), input.installationId);
    console.log(JSON.stringify(erased));
  } finally {
    await pool.end();
  }
}

main().catch(() => {
  console.error('Desktop metrics erasure failed');
  process.exitCode = 1;
});
