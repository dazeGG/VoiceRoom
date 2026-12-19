import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';

const normalizer = path.resolve(import.meta.dirname, '../build/normalize-docker-manifests.mts');
const files = ['package.json', 'package-lock.json', 'apps/api/package.json', 'packages/shared/package.json'];

function installInputs(
  t: TestContext,
  version: string,
  dependencyRange = 'file:../../packages/shared',
  locked = version
) {
  const cwd = mkdtempSync(path.join(tmpdir(), 'voiceroom-docker-dependencies-'));
  t.after(() => rmSync(cwd, { force: true, recursive: true }));
  const root = { name: 'voiceroom', version, workspaces: ['apps/*', 'packages/*'] };
  const api = { name: '@voiceroom/api', version, dependencies: { '@voiceroom/shared': dependencyRange } };
  const shared = { name: '@voiceroom/shared', version };
  const lock = {
    name: root.name,
    version,
    lockfileVersion: 3,
    packages: {
      '': root,
      'apps/api': { ...api, version: locked },
      'packages/shared': shared,
      'node_modules/@voiceroom/shared': { resolved: 'packages/shared', link: true },
      'node_modules/example': { version: '4.1.2', integrity: 'sha512-example' }
    }
  };
  mkdirSync(path.join(cwd, 'apps/api'), { recursive: true });
  mkdirSync(path.join(cwd, 'packages/shared'), { recursive: true });
  for (const [index, value] of [root, lock, api, shared].entries()) {
    const file = files[index];
    assert.ok(file);
    writeFileSync(path.join(cwd, file), JSON.stringify(value) + '\n');
  }
  const read = () => files.map((file) => readFileSync(path.join(cwd, file), 'utf8'));
  const before = read();
  const result = spawnSync(process.execPath, [normalizer], { cwd, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  return { before, after: read() };
}

test('paired release versions leave identical Docker install inputs', (t) => {
  const first = installInputs(t, '1.2.3');
  const second = installInputs(t, '1.2.4');
  assert.notDeepEqual(first.before, second.before);
  assert.deepEqual(first.after, second.after);
  assert.ok(first.after[1]?.includes('"version":"4.1.2","integrity":"sha512-example"'));
});

test('workspace dependency ranges tied to release versions preserve the original manifests', (t) => {
  const { before, after } = installInputs(t, '1.2.3', '^1.2.3');
  assert.deepEqual(after, before);
});

test('an unpaired workspace version is retained on both sides of the lock', (t) => {
  const { before, after } = installInputs(t, '1.2.3', undefined, '1.2.2');
  assert.equal(after[2], before[2]);
  assert.ok(after[1]?.includes('"apps/api":{"name":"@voiceroom/api","version":"1.2.2"'));
});
