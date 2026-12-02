// Down migrations run one at a time from the head, so reaching one migration
// also undoes every still-applied migration after it.

import assert from 'node:assert/strict';
import { Client } from 'pg';
import { expectedMigrationCatalog, runMigrations } from '../src/lib/migrate.ts';

const SILENT = { log() {}, info() {}, warn() {}, error() {} };

/** How many down steps undo `name` from the fully migrated schema. */
export function rollbackCountThrough(name: string): number {
  const names = expectedMigrationCatalog();
  const index = names.indexOf(name.replace(/\.(?:c?js|ts)$/, ''));
  assert.notEqual(index, -1, `${name} is missing from the migrations directory`);
  return names.length - index;
}

/** Rolls the database back until `name` is undone; answers the number of steps. */
export async function rollBackThrough(databaseUrl: string, name: string): Promise<number> {
  const migration = name.replace(/\.(?:c?js|ts)$/, '');
  const client = new Client({ connectionString: databaseUrl });
  await client.connect();
  let steps: number;
  try {
    const { rows } = await client.query<{ name: string }>('SELECT name FROM pgmigrations ORDER BY id DESC');
    steps = rows.findIndex((row) => row.name === migration) + 1;
    assert.ok(steps > 0, `${name} is not applied`);
  } finally {
    await client.end();
  }
  for (let step = 0; step < steps; step += 1) {
    assert.equal((await runMigrations({ databaseUrl, direction: 'down', logger: SILENT })).length, 1);
  }
  return steps;
}
