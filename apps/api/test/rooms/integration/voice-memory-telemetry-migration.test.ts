import assert from 'node:assert/strict';
import test from 'node:test';
import { runMigrations } from '../../../src/lib/migrate.ts';
import type { VoiceSessionSamples } from '../../../src/platform/db/schema.ts';
import { createTestDatabase } from '../../db-harness.ts';
import { rollBackThrough } from '../../migration-steps.ts';

const MIGRATION = '20261201150000_keep_voice_memory_telemetry';
const SILENT = { log() {}, info() {}, warn() {}, error() {} };
const skip = !process.env.TEST_DATABASE_URL;
type MemoryRow = Pick<
  VoiceSessionSamples,
  'memory_total_mb_sum' | 'memory_total_mb_max' | 'memory_polls' | 'memory_by_type'
>;

test(
  'voice memory columns migrate old samples forward and can be dropped without removing the samples',
  { skip },
  async (t) => {
    const { cleanup, databaseUrl, pool } = await createTestDatabase(t);
    t.after(cleanup);
    const rolledBack = await rollBackThrough(databaseUrl, MIGRATION);
    const stayId = 'a5acab6c-f24d-42bf-801c-1fa590f108c9';
    await pool.query('INSERT INTO voice_sessions (id, joined_at, left_at) VALUES ($1, now(), now())', [stayId]);
    await pool.query('INSERT INTO voice_session_samples (stay_id, at, cpu_polls) VALUES ($1, now(), 3)', [stayId]);

    const reapplied = await runMigrations({ databaseUrl, logger: SILENT });
    assert.equal(reapplied.length, rolledBack);
    assert.equal(reapplied[0]?.name, MIGRATION);
    const readMemory = () =>
      pool.query<MemoryRow>(
        'SELECT memory_total_mb_sum, memory_total_mb_max, memory_polls, memory_by_type FROM voice_session_samples'
      );
    assert.deepEqual((await readMemory()).rows, [
      { memory_total_mb_sum: null, memory_total_mb_max: null, memory_polls: null, memory_by_type: null }
    ]);
    await pool.query(
      'UPDATE voice_session_samples SET memory_total_mb_sum = 128.5, memory_total_mb_max = 128.5, memory_polls = 1, memory_by_type = $1',
      [{ GPU: { mbSum: 128.5, mbMax: 128.5, polls: 1 } }]
    );

    await rollBackThrough(databaseUrl, MIGRATION);
    await assert.rejects(readMemory(), { code: '42703' });
    assert.deepEqual(
      (await pool.query<{ stay_id: string; cpu_polls: number }>('SELECT stay_id, cpu_polls FROM voice_session_samples'))
        .rows,
      [{ stay_id: stayId, cpu_polls: 3 }]
    );
  }
);
