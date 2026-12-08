import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const root = path.resolve(import.meta.dirname, '../..');
const bash = spawnSync('bash', ['-c', 'true'], { timeout: 3000 }).status === 0;
const python = spawnSync('python3', ['--version'], { timeout: 3000 }).status === 0;

test('a failed initial purge is reported and leaves the hourly retention timer enabled', { skip: !bash }, () => {
  const result = spawnSync(
    'bash',
    [
      '-c',
      `
      systemctl() {
        printf '%s\\n' "$*"
        case "$1" in
          start) return 1 ;;
        esac
      }
      source scripts/umami/install.sh
      activate_retention synthetic
      `
    ],
    { cwd: root, encoding: 'utf8' }
  );
  assert.equal(result.status, 1, result.stderr);
  assert.deepEqual(result.stdout.trim().split('\n'), [
    'daemon-reload',
    'enable --now voiceroom-umami-retention@synthetic.timer',
    'start voiceroom-umami-retention@synthetic.service'
  ]);
  assert.match(result.stderr, /initial Umami retention purge failed/);
});

test(
  'the staged retention timer runs installed SQL through the rollback stack’s PostgreSQL service',
  {
    skip: !bash || process.platform !== 'linux'
  },
  (t) => {
    const stage = mkdtempSync(path.join(os.tmpdir(), 'vr-umami-retention-'));
    t.after(() => rmSync(stage, { recursive: true, force: true }));
    const project = path.join(stage, 'deployment checkout');
    const config = path.join(stage, 'etc', 'voiceroom', 'umami');
    const instance = path.join(config, 'synthetic');
    const units = path.join(stage, 'etc', 'systemd', 'system');
    const password = path.join(stage, 'password');
    mkdirSync(project);
    // Only postgres is defined, as in a rollback to a pre-Umami release.
    writeFileSync(path.join(project, 'docker-compose.yml'), 'services: {postgres: {image: postgres:16-alpine}}\n');
    writeFileSync(path.join(project, '.env'), 'COMPOSE_PROFILES=site-analytics\n');
    writeFileSync(password, 'synthetic-credential\n');
    const install = spawnSync('bash', ['scripts/umami/install.sh', 'synthetic', project, password, '--stage', stage], {
      cwd: root,
      encoding: 'utf8'
    });
    assert.equal(install.status, 0, install.stderr);
    const service = readFileSync(path.join(units, 'voiceroom-umami-retention@.service'), 'utf8');
    const timer = readFileSync(path.join(units, 'voiceroom-umami-retention@.timer'), 'utf8');
    assert.match(service, /^LoadCredential=pg-password:\/etc\/voiceroom\/umami\/%i\/pg-password$/m);
    assert.match(service, /^LogNamespace=voiceroom$/m);
    assert.match(
      service,
      /^ExecStart=\/bin\/bash \/etc\/voiceroom\/umami\/retain\.sh \/etc\/voiceroom\/umami\/%i\/deploy-path$/m
    );
    assert.match(timer, /^OnCalendar=hourly$/m);
    assert.match(timer, /^Persistent=true$/m);
    if (process.platform !== 'win32') {
      assert.equal(statSync(path.join(instance, 'pg-password')).mode & 0o777, 0o600);
    }
    const bin = path.join(stage, 'bin');
    mkdirSync(bin);
    writeFileSync(
      path.join(bin, 'docker'),
      `#!/usr/bin/env bash
set -eu
test -f docker-compose.yml
test "$PGPASSWORD" = synthetic-credential
test "$COMPOSE_PROFILES" = ''
printf '%s\n' "$@"
cat
`,
      { mode: 0o755 }
    );
    const run = spawnSync('bash', [path.join(config, 'retain.sh'), path.join(instance, 'deploy-path')], {
      cwd: stage,
      env: { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}`, CREDENTIALS_DIRECTORY: instance },
      encoding: 'utf8'
    });
    assert.equal(run.status, 0, run.stderr);
    assert.match(run.stdout, /^compose\nexec\n-T\n-e\nPGPASSWORD\n/);
    assert.match(
      run.stdout,
      /postgres\npsql\n-X\n-v\nON_ERROR_STOP=1\n-h\n127\.0\.0\.1\n-U\numami_retention\n-d\numami\n-f\n-/
    );
    assert.match(run.stdout, /CALL voice_room_analytics\.retain\(\);/);
    assert.doesNotMatch(run.stdout, /synthetic-credential/);
  }
);

test('the journal probe selects API request durations and fails for an empty sample', { skip: !python }, () => {
  const record = (evt: string, route: string, durationMs: number | string | boolean) =>
    JSON.stringify({ MESSAGE: JSON.stringify({ evt, route, durationMs }) });
  const noise = [
    'damaged journal line',
    JSON.stringify({ MESSAGE: 'plain text' }),
    record('http.request', '/site-analytics/collect', 1234),
    record('client.report', '/api/capabilities', 4321),
    record('http.request', '/api/capabilities', '1234'),
    record('http.request', '/api/capabilities', true),
    record('http.request', '/api/capabilities', -1)
  ];
  const run = (lines: string[]) =>
    spawnSync('python3', ['scripts/api-journal-p95.py'], { cwd: root, input: lines.join('\n'), encoding: 'utf8' });
  const sample = run([
    ...noise,
    ...Array.from({ length: 20 }, (_, i) => record('http.request', '/api/capabilities', (20 - i) / 2))
  ]);
  assert.equal(sample.status, 0, sample.stderr);
  assert.equal(sample.stdout.trim(), 'requests 20 API p95 ms 9.5');
  const empty = run(noise);
  assert.equal(empty.status, 1);
  assert.match(empty.stderr, /API request sample is empty/);
});
