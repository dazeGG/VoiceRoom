import { spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { isArray } from '../../packages/shared/src/guards.ts';
import { checkScope, fullCheckScope, gitOutput, type CheckScope } from './check-scope.mts';

type Lane = 'types' | 'conventions' | 'lint' | 'build';
export interface Command {
  args: string[];
  npm?: boolean;
  env?: NodeJS.ProcessEnv;
  cwd?: string;
}

const ROOT = resolve(import.meta.dirname, '../..');
const npm = (...args: string[]): Command => ({ args, npm: true });

function deployContracts(builds: string[]): Command[] {
  const targets = ['web', 'widget'].filter((name) => builds.includes('apps/' + name));
  if (!targets.length) return [];
  return [
    {
      ...npm(
        '--workspace',
        'apps/web',
        'run',
        'test',
        '--',
        'test/deploy-contract.test.ts',
        '-t',
        `a production (${targets.join('|')}) build keeps the deployment contract`
      ),
      env: { WEB_DEPLOY_CONTRACT: 'built' }
    }
  ];
}

export function checkCommands(lane: Lane, scope: CheckScope): Command[] {
  if (scope.mode === 'full') {
    return lane === 'build'
      ? [npm('run', 'build:app'), ...deployContracts(scope.builds)]
      : [npm('run', 'check:app:' + lane)];
  }
  // The protected Site lane owns the Astro checks and build.
  const workspaces = scope.workspaces.filter((dir) => dir !== 'apps/site');
  const projects = scope.scriptsTypes ? [...workspaces, 'scripts'] : workspaces;
  switch (lane) {
    case 'types': {
      const checks = workspaces.map((dir) => npm('--workspace', dir, 'run', 'check'));
      if (scope.scriptsTypes) checks.push({ args: ['node_modules/typescript/bin/tsc', '-p', 'scripts/tsconfig.json'] });
      return checks;
    }
    case 'lint':
      return projects.length
        ? [
            {
              args: [
                '--max-old-space-size=8192',
                'node_modules/eslint/bin/eslint.js',
                '--cache',
                '--cache-location',
                'node_modules/.cache/eslint/',
                '--',
                ...projects
              ]
            }
          ]
        : [];
    case 'conventions':
      return projects.length
        ? [
            ...['check-web-palette', 'check-web-styles', 'check-kit-usage', 'check-test-source-reads'].map(
              (script) => ({ args: [`scripts/${script}.mts`, '--app'] })
            ),
            { args: ['scripts/check-type-coverage.mts', ...projects.map((dir) => '--workspace=' + dir)] },
            {
              args: [
                'node_modules/prettier/bin/prettier.cjs',
                ...projects,
                '--check',
                '--log-level',
                'warn',
                '--cache',
                '--cache-location',
                'node_modules/.cache/prettier/'
              ]
            }
          ]
        : [];
    case 'build':
      return [...scope.builds.map((dir) => npm('--workspace', dir, 'run', 'build')), ...deployContracts(scope.builds)];
  }
}

export function runCommand(command: Command) {
  const npmPath = process.env.npm_execpath ?? join(dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js');
  const directNpm = command.npm && !process.env.npm_execpath && process.platform !== 'win32';
  const args = command.npm && !directNpm ? [npmPath, ...command.args] : command.args;
  console.log(`> ${command.npm ? 'npm' : 'node'} ${command.args.map((arg) => JSON.stringify(arg)).join(' ')}`);
  const result = spawnSync(directNpm ? 'npm' : process.execPath, args, {
    cwd: command.cwd ?? ROOT,
    env: { ...process.env, ...command.env },
    stdio: 'inherit'
  });
  if (result.error) throw result.error;
  return result.status ?? 1;
}

function runnerScope() {
  if (process.env.CHECK_MODE !== 'scoped') return fullCheckScope('full verification policy');
  const tested = process.env.GITHUB_SHA ?? '';
  if (
    gitOutput(['rev-parse', 'HEAD'], ROOT).trim() !== tested ||
    gitOutput(['status', '--porcelain', '-z', '--untracked-files=all'], ROOT)
  ) {
    throw new Error('The checkout does not match the tested tree');
  }
  try {
    const versions: unknown = JSON.parse(process.env.CHECK_VERSION_DIRS ?? '[]');
    if (!isArray(versions) || !versions.every((dir): dir is string => typeof dir === 'string')) {
      return fullCheckScope('invalid version metadata evidence');
    }
    return checkScope(process.env.BASE_SHA ?? '', tested, versions, ROOT);
  } catch {
    return fullCheckScope('invalid version metadata evidence');
  }
}

if (import.meta.main) {
  const lane = process.argv[2];
  if (lane !== 'scope' && lane !== 'types' && lane !== 'conventions' && lane !== 'lint' && lane !== 'build') {
    throw new Error('Expected scope, types, conventions, lint or build');
  }
  const scope = runnerScope();
  console.log(JSON.stringify(scope));
  if (lane !== 'scope') {
    for (const command of checkCommands(lane, scope)) {
      const status = runCommand(command);
      if (status !== 0) process.exit(status);
    }
  }
}
