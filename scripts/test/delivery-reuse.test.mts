import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';

const script = (name: string) => path.resolve(import.meta.dirname, '../cd', name);
const linux = process.platform === 'linux' && spawnSync('bash', ['-c', 'command -v jq']).status === 0;
const digest = 'sha256:' + 'b'.repeat(64);

function commands(t: TestContext) {
  const cwd = mkdtempSync(path.join(tmpdir(), 'voiceroom-delivery-'));
  t.after(() => rmSync(cwd, { force: true, recursive: true }));
  const file = (name: string, value: string) => {
    const target = path.join(cwd, name);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, value);
  };
  const command = (name: string, body: string) =>
    writeFileSync(path.join(cwd, name), '#!/bin/bash\nset -eu\n' + body + '\n', { mode: 0o755 });
  const run = (name: string, args: string[], env: Record<string, string> = {}) =>
    spawnSync('/bin/bash', [script(name), ...args], {
      cwd,
      encoding: 'utf8',
      env: { ...process.env, ...env, PATH: [cwd, process.env.PATH ?? ''].join(path.delimiter) }
    });
  return { cwd, file, command, run, exists: (name: string) => existsSync(path.join(cwd, name)) };
}

test('delivery keys follow tracked target inputs and resolved base images', { skip: !linux }, (t) => {
  const { cwd, command, file, run } = commands(t);
  const git = (...args: string[]) => execFileSync('git', args, { cwd, stdio: 'pipe' });
  const commit = () => {
    git('add', '.');
    git('-c', 'user.name=ci', '-c', 'user.email=ci@example.test', 'commit', '-qm', 'inputs');
  };
  const key = (base = digest) => {
    const result = run('delivery-inputs.sh', ['api'], { DIGEST: base });
    assert.equal(result.status, 0, result.stderr);
    const keyLine = result.stdout.split('\n')[0];
    assert.match(keyLine ?? '', /^key=[a-f0-9]{64}$/);
    assert.ok(result.stdout.includes('NODE_IMAGE=node:24@' + base));
    return keyLine;
  };
  git('init', '-q');
  command('docker', 'printf \'{"digest":"%s"}\\n\' "$DIGEST"');
  file('Dockerfile', 'ARG NODE_IMAGE=node:24\n');
  file('apps/api/entry.ts', 'export const api = true;\n');
  file('apps/widget/entry.ts', 'export const widget = true;\n');
  commit();
  const original = key();
  file('apps/widget/entry.ts', 'export const widget = false;\n');
  commit();
  assert.equal(key(), original);
  assert.notEqual(key('sha256:' + 'c'.repeat(64)), original);
  file('apps/api/entry.ts', 'export const api = false;\n');
  commit();
  assert.notEqual(key(), original);
});

test('only the exact successful main push may authorize a production delivery', { skip: !linux }, (t) => {
  const { command, file, run, exists } = commands(t);
  const previous = 'a'.repeat(40);
  const expected = 'b'.repeat(40);
  const valid = {
    event: 'push',
    head_branch: 'main',
    head_sha: expected,
    path: '.github/workflows/prepare-production.yml',
    status: 'completed',
    conclusion: 'success'
  };
  file(
    'artifacts',
    JSON.stringify({
      artifacts: Array.from({ length: 5 }, (_, id) => ({ id, expired: false, workflow_run: { id } }))
    })
  );
  file('run-0', JSON.stringify({ ...valid, event: 'pull_request' }));
  file('run-1', JSON.stringify({ ...valid, head_sha: previous }));
  file('run-2', JSON.stringify({ ...valid, path: '.github/workflows/other.yml' }));
  file('run-3', JSON.stringify({ ...valid, conclusion: 'failure' }));
  file('run-4', JSON.stringify(valid));
  command(
    'gh',
    [
      'case "$*" in',
      '  *"/artifacts -f name=delivery-main-api"*) cat artifacts ;;',
      '  *"/runs/") exit 2 ;;',
      '  *"/runs/"*) cat "run-${2##*/}" ;;',
      '  *"/artifacts/4/zip") printf "%s\\n" "$DIGEST" ;;',
      '  *) touch unauthorized-download; exit 1 ;;',
      'esac'
    ].join('\n')
  );
  command('unzip', 'cat "$2"');
  command('docker', '[[ "$*" == "buildx imagetools inspect ghcr.io/example/api@$DIGEST" ]]');
  const args = ['delivery-main-api', 'main', 'prepare-production.yml', expected, 'ghcr.io/example/api'];
  const env = { DIGEST: digest, GITHUB_REPOSITORY: 'example/voiceroom' };
  const hit = run('find-delivery-build.sh', args, env);
  assert.equal(hit.status, 0, hit.stderr);
  assert.equal(hit.stdout.trim(), digest);
  assert.equal(exists('unauthorized-download'), false);
  command('docker', 'exit 1');
  const unavailable = run('find-delivery-build.sh', args, env);
  assert.equal(unavailable.status, 0, unavailable.stderr);
  assert.equal(unavailable.stdout, '');
});

test(
  'public readiness requires the selected content even when stale responses return HTTP 200',
  { skip: !linux },
  (t) => {
    const { command, file, run } = commands(t);
    command('curl', 'output=; while [ "$1" != -o ]; do shift; done; output=$2; cp response "$output"');
    const env = { PUBLIC_PROBE_ATTEMPTS: '1' };
    file('response', '{"version":"previous"}');
    const webProbe = ['https://example.test/_app/version.json', 'version', 'next'];
    assert.equal(run('probe-public-release.sh', webProbe, env).status, 1);
    file('response', '{"version":"next"}');
    assert.equal(run('probe-public-release.sh', webProbe, env).status, 0);
    file('expected', '<script src="/new.js"></script>');
    file('response', '<script src="/old.js"></script>');
    const widgetProbe = ['https://example.test/embed/v1/', 'file', 'expected'];
    assert.equal(run('probe-public-release.sh', widgetProbe, env).status, 1);
    file('response', '<script src="/new.js"></script>');
    assert.equal(run('probe-public-release.sh', widgetProbe, env).status, 0);
  }
);

test('public Admin readiness expects the unauthenticated staff handoff', { skip: !linux }, (t) => {
  const { command, file, run } = commands(t);
  command('curl', '[[ "$*" == *"Accept: text/html"* && "$1" != *L* ]]; cat response');
  const args = ['https://admin.example.test', 'admin'];
  const env = { PUBLIC_PROBE_ATTEMPTS: '1' };
  file('response', '200\t');
  assert.equal(run('probe-public-release.sh', args, env).status, 1);
  file('response', '302\thttps://example.test/api/staff/handoff?state=test-state');
  assert.equal(run('probe-public-release.sh', args, env).status, 0);
});
