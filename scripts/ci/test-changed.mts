import { readdirSync } from 'node:fs';
import { basename, join, relative, resolve, sep } from 'node:path';
import { requireTestDatabase } from '../../apps/api/test/require-test-database-url.ts';
import { runTestFiles } from './api-tests.mts';
import { gitOutput } from './check-scope.mts';
import { runCommand } from './run-check-scope.mts';

const ROOT = resolve(import.meta.dirname, '../..');
const VITEST = ['apps/admin', 'apps/meet', 'apps/web', 'apps/widget', 'packages/call', 'packages/ui-kit'];
const SUITES = [...VITEST, 'apps/api', 'apps/site', 'packages/shared', 'scripts'];
const TEST = /\.test\.(?:ts|mts)$/;
const owner = (path: string) => SUITES.find((suite) => path.startsWith(suite + '/'));
const portable = (path: string) => path.split(sep).join('/');

export function selectChangedTests(changed: string[], inventory: string[]) {
  const known = new Set(inventory);
  const files = new Set<string>();
  const unmatched: string[] = [];
  for (const path of new Set(changed)) {
    if (known.has(path)) {
      files.add(path);
      continue;
    }
    if (/^(?:docs\/.*\.md|README\.md)$/i.test(path)) continue;
    const suite = owner(path);
    if (!suite || (suite !== 'scripts' && !path.startsWith(suite + '/src/')) || TEST.test(path)) {
      unmatched.push(path);
      continue;
    }
    const name = basename(path).replace(/\.[^.]+$/, '');
    const matches = inventory.filter((file) => owner(file) === suite && basename(file).replace(TEST, '') === name);
    if (!matches.length) unmatched.push(path);
    for (const file of matches) files.add(file);
  }
  return { files: [...files].sort(), unmatched: unmatched.sort() };
}

function testInventory() {
  return SUITES.flatMap((suite) =>
    readdirSync(join(ROOT, suite, 'test'), { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile() && TEST.test(entry.name))
      .map((entry) => portable(relative(ROOT, join(entry.parentPath, entry.name))))
  ).sort();
}

function changedPaths() {
  return [
    ...gitOutput(['diff', '--name-only', '--no-renames', '-z', 'HEAD', '--'], ROOT).split('\0'),
    ...gitOutput(['ls-files', '--others', '--exclude-standard', '-z'], ROOT).split('\0')
  ].filter(Boolean);
}

async function main(args: string[]) {
  const started = Date.now();
  const inventory = testInventory();
  const changed = !args.length || (args.length === 1 && args[0] === '--changed');
  const selection = changed
    ? selectChangedTests(changedPaths(), inventory)
    : { files: [...new Set(args.map((path) => portable(relative(ROOT, resolve(ROOT, path)))))], unmatched: [] };
  for (const file of selection.files) {
    if (!inventory.includes(file)) throw new Error('Expected a repository-relative test file: ' + file);
  }
  if (selection.unmatched.length)
    console.warn('Select test files explicitly for these changed inputs:\n' + selection.unmatched.join('\n'));
  if (!selection.files.length) throw new Error('No focused tests selected. Pass repository-relative test files.');

  const api = selection.files.filter((file) => owner(file) === 'apps/api');
  const apiIntegration = api.filter((file) => file.includes('/integration/'));
  if (apiIntegration.length) await requireTestDatabase();
  const apiUnit = api.filter((file) => !apiIntegration.includes(file));
  if (apiUnit.length) runTestFiles(apiUnit, 'unit');
  if (apiIntegration.length) runTestFiles(apiIntegration, 'integration');
  const nodeFiles = selection.files.filter((file) => !api.includes(file) && !VITEST.includes(owner(file) ?? ''));
  if (nodeFiles.length && runCommand({ args: ['--test', ...nodeFiles] })) return 1;
  for (const suite of VITEST) {
    const files = selection.files.filter((file) => owner(file) === suite).map((file) => file.slice(suite.length + 1));
    if (files.length && runCommand({ npm: true, args: ['--workspace', suite, 'run', 'test', '--', ...files] }))
      return 1;
  }
  const seconds = (Date.now() - started) / 1000;
  console.log(`Focused tests ran in ${seconds.toFixed(1)} s (30 s target).`);
  return selection.unmatched.length ? 1 : 0;
}

if (import.meta.main) {
  process.exitCode = await main(process.argv.slice(2));
}
