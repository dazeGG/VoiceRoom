import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { checkScope, fullCheckScope, gitOutput, scopeChecks } from '../ci/check-scope.mts';
import { workspace } from '../ci/routing-inputs.mts';
import { checkCommands } from '../ci/run-check-scope.mts';
import { selectChangedTests } from '../ci/test-changed.mts';
import { manifestVersionOnly } from '../ci/version-metadata.mts';

const dirs = [
  'packages/shared',
  'packages/ui-kit',
  'packages/ui',
  'packages/call',
  'apps/api',
  'apps/web',
  'apps/meet',
  'apps/widget',
  'apps/admin',
  'apps/site'
];
const name = (dir: string) => '@voiceroom/' + dir.slice(dir.indexOf('/') + 1);
const manifest = (dir: string, version = '1.0.0') => ({
  name: name(dir),
  version,
  ...(dir === 'apps/web' || dir === 'apps/widget' ? { dependencies: { '@voiceroom/call': '*' } } : {})
});
const tree = dirs.map((dir) => workspace(dir, manifest(dir)));

test('isolated Admin changes run only the Admin app checks and build', () => {
  const scope = scopeChecks(['apps/admin/src/pages/Product.vue'], [tree, tree]);
  assert.equal(scope.mode, 'scoped');
  assert.deepEqual(scope.workspaces, ['apps/admin']);
  assert.deepEqual(
    checkCommands('types', scope).map(({ args }) => args),
    [['--workspace', 'apps/admin', 'run', 'check']]
  );
  assert.deepEqual(
    checkCommands('build', scope).map(({ args }) => args),
    [['--workspace', 'apps/admin', 'run', 'build']]
  );
});

test('reverse consumers, cross-workspace test imports and production artifact checks are retained', () => {
  const scope = scopeChecks(['packages/call/src/engine.ts'], [tree, tree]);
  assert.deepEqual(scope.workspaces, ['packages/ui-kit', 'packages/call', 'apps/web', 'apps/widget']);
  assert.equal(scope.scriptsTypes, true);
  const builds = checkCommands('build', scope);
  assert.equal(builds.length, 3);
  assert.deepEqual(builds.at(-1)?.env, { WEB_DEPLOY_CONTRACT: 'built' });
  assert.match(builds.at(-1)?.args.at(-1) ?? '', /web\|widget/);

  const widget = scopeChecks(['apps/widget/src/http.ts'], [tree, tree]);
  assert.ok(widget.workspaces.includes('apps/web'));
  assert.deepEqual(widget.builds, ['apps/widget']);
});

test('shared, configuration, migration and unresolved graph inputs retain full checks', () => {
  for (const path of [
    'packages/shared/src/contract.ts',
    'apps/api/src/migrations/change.ts',
    'apps/api/src/lib/migrate.ts',
    'apps/api/src/platform/db/schema.ts',
    'apps/admin/vite.config.ts',
    'apps/admin/package.json',
    'package-lock.json',
    'scripts/other.mts',
    '.github/workflows/ci.yml',
    'unexpected'
  ]) {
    const scope = scopeChecks([path], [tree, tree]);
    assert.equal(scope.mode, 'full', path);
    assert.deepEqual(checkCommands('types', scope), checkCommands('types', fullCheckScope('full')));
  }
  assert.equal(scopeChecks(['apps/admin/src/a.ts'], [tree.slice(1), tree]).mode, 'full');
  const unknown = workspace('apps/admin', { ...manifest('apps/admin'), dependencies: { '@voiceroom/unknown': '*' } });
  assert.equal(
    scopeChecks(['apps/admin/src/a.ts'], [tree, [...tree.filter((w) => w.dir !== unknown.dir), unknown]]).mode,
    'full'
  );
});

test('the Git runner validates both sides of paired version metadata and preserves the component build', () => {
  const root = mkdtempSync(join(tmpdir(), 'vr-check-scope-'));
  try {
    const git = (...args: string[]) => gitOutput(args, root).trim();
    const write = (path: string, value: unknown) => {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), JSON.stringify(value));
    };
    const commit = (subject: string) => {
      git('add', '.');
      git(
        '-c',
        'user.name=VoiceRoom Test',
        '-c',
        'user.email=test@example.invalid',
        '-c',
        'commit.gpgsign=false',
        'commit',
        '-m',
        subject
      );
      return git('rev-parse', 'HEAD');
    };
    const lock = (version: string, apiVersion = '1.0.0') => ({
      lockfileVersion: 3,
      packages: Object.fromEntries(
        dirs.map((dir) => [dir, { version: dir === 'apps/web' ? version : dir === 'apps/api' ? apiVersion : '1.0.0' }])
      )
    });
    git('init');
    write('package.json', { workspaces: dirs });
    for (const dir of dirs) write(dir + '/package.json', manifest(dir));
    write('package-lock.json', lock('1.0.0'));
    const base = commit('baseline');
    write('apps/web/package.json', manifest('apps/web', '1.0.1'));
    write('package-lock.json', lock('1.0.1'));
    const head = commit('paired versions');
    const scope = checkScope(base, head, ['apps/web'], root);
    assert.equal(scope.mode, 'scoped');
    assert.deepEqual(scope.builds, ['apps/web']);
    assert.equal(checkScope(head, base, ['apps/web'], root).mode, 'full');
    assert.equal(checkScope(base, head, [], root).mode, 'full');
    write('package-lock.json', lock('1.0.1', '1.0.9'));
    const forged = commit('unpaired lock version');
    assert.equal(checkScope(base, forged, ['apps/web'], root).mode, 'full');
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

test('only plain release versions qualify as manifest metadata', () => {
  const before = JSON.stringify(manifest('apps/web'));
  for (const version of ['1.0', '01.0.1', '1.0.1-rc.1', '1.0.1+build', '1.0.1\n']) {
    assert.equal(manifestVersionOnly(before, JSON.stringify(manifest('apps/web', version))), false);
  }
  assert.equal(manifestVersionOnly(before, JSON.stringify(manifest('apps/web', '1.0.1'))), true);
});

test('local discovery selects direct and same-workspace counterpart tests and reports unmatched inputs', () => {
  const admin = 'apps/admin/test/product.test.ts';
  const call = 'packages/call/test/jsdom/product.test.ts';
  assert.deepEqual(
    selectChangedTests(['apps/admin/src/product.ts', call, 'docs/README.md', 'package.json'], [admin, call]),
    { files: [admin, call], unmatched: ['package.json'] }
  );
  assert.deepEqual(selectChangedTests(['apps/api/src/product.ts'], [admin, call]), {
    files: [],
    unmatched: ['apps/api/src/product.ts']
  });
});
