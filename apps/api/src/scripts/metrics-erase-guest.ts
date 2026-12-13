import { readDatabaseConfig } from '../app/config.ts';
import { eraseGuestMetrics } from '../domains/admin/metrics-history.repository.ts';
import { kyselyOn } from '../platform/db/kysely.ts';
import { createDbPool } from '../platform/db/pool.ts';

async function main() {
  const guestId = normalizeGuestId(process.argv[2]);
  if (!guestId || process.argv.length !== 3) {
    console.error('Expected exactly one guest UUID');
    process.exitCode = 1;
    return;
  }
  const { url } = readDatabaseConfig();
  const pool = createDbPool({ databaseUrl: url, max: 1 });
  try {
    const erased = await eraseGuestMetrics(kyselyOn(pool), guestId);
    console.log(JSON.stringify(erased));
  } finally {
    await pool.end();
  }
}

main().catch(() => {
  console.error('Guest metrics erasure failed');
  process.exitCode = 1;
});
import { normalizeGuestId } from '@voiceroom/shared/validation';
