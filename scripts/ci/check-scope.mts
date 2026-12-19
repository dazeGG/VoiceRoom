import { execFileSync } from 'node:child_process';
import { pairedVersionMetadata } from './version-metadata.mts';
import { reverseConsumers, workspace, workspaceDirs, type RoutingWorkspace } from './routing-inputs.mts';

const WEB = 'apps/web';
const API = 'apps/api';
const SUPPORTED = [
  'packages/shared',
  'packages/ui-kit',
  'packages/ui',
  'packages/call',
  API,
  WEB,
  'apps/meet',
  'apps/widget',
  'apps/admin',
  'apps/site'
];
const BUILDABLE = ['apps/web', 'apps/admin', 'apps/meet', 'apps/widget'];
const VERSIONED_APPS = [API, 'apps/site', ...BUILDABLE];
const SHA = /^[a-f0-9]{40}$/;

export interface CheckScope {
  mode: 'full' | 'scoped';
  workspaces: string[];
  builds: string[];
  scriptsTypes: boolean;
  reason: string;
}

export function fullCheckScope(reason: string): CheckScope {
  return { mode: 'full', workspaces: [...SUPPORTED], builds: [...BUILDABLE], scriptsTypes: true, reason };
}

function workspaceOrder(dirs: Set<string>) {
  return SUPPORTED.filter((dir) => dirs.has(dir));
}

export function scopeChecks(
  paths: string[],
  trees: RoutingWorkspace[][],
  versionDirs: readonly string[] = []
): CheckScope {
  if (
    trees.length !== 2 ||
    trees.some(
      (tree) =>
        tree.length !== SUPPORTED.length ||
        SUPPORTED.some(
          (dir) => !tree.some((w) => w.dir === dir && w.name === '@voiceroom/' + dir.slice(dir.indexOf('/') + 1))
        )
    )
  ) {
    return fullCheckScope('unrecognized workspace inventory');
  }
  const owners = new Set<string>();
  const newTree = trees[1] ?? [];
  for (const dir of versionDirs) {
    if (
      !paths.includes(dir + '/package.json') ||
      !paths.includes('package-lock.json') ||
      !VERSIONED_APPS.includes(dir)
    ) {
      return fullCheckScope('inconsistent version metadata evidence');
    }
    owners.add(dir);
  }
  for (const path of paths) {
    if (path === 'package-lock.json' && versionDirs.length > 0) continue;
    if (/^(?:docs\/.*\.md|README\.md)$/i.test(path) && !/(?:^|\/)AGENTS\.md$/i.test(path)) continue;
    const owner = newTree.find(({ dir }) => path.startsWith(dir + '/'));
    if (!owner) return fullCheckScope('shared tooling, deployment or unknown path');
    if (path === owner.dir + '/package.json' && versionDirs.includes(owner.dir)) continue;
    const local = path.slice(owner.dir.length + 1);
    if (
      owner.dir === 'packages/shared' ||
      /^src\/(?:migrations\/|(?:lib|scripts)\/migrate\.ts$|platform\/db\/schema\.ts$)/.test(local) ||
      !/^(?:src\/|test\/|public\/|embed\/|assets\/|e2e\/|ui-audit-e2e\/|index\.html$)/.test(local) ||
      /(?:^|\/)(?:AGENTS\.md|Dockerfile(?:\.[^/]+)?|package(?:-lock)?\.json|tsconfig[^/]*\.json|[^/]*\.config\.[^/]+)$/i.test(
        local
      )
    ) {
      return fullCheckScope('shared contracts, migrations, tooling or unknown workspace input');
    }
    owners.add(owner.dir);
  }
  try {
    const names = new Set(newTree.filter(({ dir }) => owners.has(dir)).map(({ name }) => name));
    const affected = new Set(reverseConsumers(trees, names).map(({ dir }) => dir));
    const builds = BUILDABLE.filter((dir) => affected.has(dir));
    if (paths.some((path) => /^(?:apps\/api\/src\/lib|apps\/site\/src|apps\/widget\/src)\//.test(path)))
      affected.add(WEB);
    if (paths.includes('apps/api/src/lib/client-log-intake.ts')) affected.add('packages/call');
    // Both package test tsconfigs can resolve Web source and harnesses through relative imports and @/.
    if (affected.has(WEB)) {
      affected.add('packages/call');
      affected.add('packages/ui-kit');
    }
    // Typed scripts import from both applications and the Call test harness.
    const scriptsTypes = [API, WEB, 'packages/call', 'packages/shared'].some((dir) => affected.has(dir));
    return {
      mode: 'scoped',
      workspaces: workspaceOrder(affected),
      builds,
      scriptsTypes,
      reason: owners.size ? 'changed workspaces and reverse consumers' : 'no application workspace input changed'
    };
  } catch {
    return fullCheckScope('unresolved workspace dependency');
  }
}

export function gitOutput(args: string[], cwd: string) {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe']
  });
}

function readWorkspaceTree(sha: string, cwd: string) {
  const blobs = new Map<string, string>();
  for (const entry of gitOutput(['ls-tree', '-rz', sha], cwd).split('\0').filter(Boolean)) {
    const tab = entry.indexOf('\t');
    const [mode, type, oid] = entry.slice(0, tab).split(' ');
    if (mode?.startsWith('100') && type === 'blob' && oid) blobs.set(entry.slice(tab + 1), oid);
  }
  const manifest = (path: string): unknown => {
    const oid = blobs.get(path);
    if (!oid) throw new Error('Missing tracked regular manifest');
    return JSON.parse(gitOutput(['cat-file', 'blob', oid], cwd));
  };
  return workspaceDirs(manifest('package.json'), [...blobs.keys()]).map((dir) =>
    workspace(dir, manifest(dir + '/package.json'))
  );
}

export function checkScope(
  base: string,
  tested: string,
  versionDirs: readonly string[],
  cwd = process.cwd()
): CheckScope {
  if (!SHA.test(base) || !SHA.test(tested)) return fullCheckScope('missing base or tested identity');
  try {
    gitOutput(['merge-base', '--is-ancestor', base, tested], cwd);
    const records = gitOutput(['diff', '--raw', '--no-renames', '-z', base, tested, '--'], cwd).split('\0');
    const paths: string[] = [];
    for (let i = 0; i < records.length - 1; i += 2) {
      const modes = /^:(000000|100644|100755) (000000|100644|100755) [a-f0-9]+ [a-f0-9]+ [AMD]$/.exec(records[i] ?? '');
      const path = records[i + 1];
      if (!modes || !path) return fullCheckScope('unsupported Git file change');
      paths.push(path);
    }
    if (versionDirs.length) {
      if (versionDirs.some((dir) => !VERSIONED_APPS.includes(dir)))
        return fullCheckScope('unknown version metadata owner');
      const readPair = (path: string): [string, string] => [
        gitOutput(['show', base + ':' + path], cwd),
        gitOutput(['show', tested + ':' + path], cwd)
      ];
      const [beforeText, afterText] = readPair('package-lock.json');
      const lockBefore: unknown = JSON.parse(beforeText);
      const lockAfter: unknown = JSON.parse(afterText);
      if (!pairedVersionMetadata(versionDirs, [lockBefore, lockAfter], (dir) => readPair(dir + '/package.json')))
        return fullCheckScope('unverified paired version metadata');
    }
    return scopeChecks(paths, [readWorkspaceTree(base, cwd), readWorkspaceTree(tested, cwd)], versionDirs);
  } catch {
    return fullCheckScope('unavailable Git comparison or workspace metadata');
  }
}
