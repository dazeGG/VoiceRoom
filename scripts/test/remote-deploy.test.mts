import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const deployScript = path.resolve(import.meta.dirname, '../cd/remote-deploy.sh');
const maintenanceScript = path.resolve(import.meta.dirname, '../cd/maintain-deploy-host.sh');
const linuxBash = process.platform === 'linux' && spawnSync('bash', ['-c', 'true']).status === 0;
const image = (target: string, tag: string) => `ghcr.io/dazegg/voiceroom-${target}:${tag}`;
const envOf = (tag: string) =>
  ['api', 'worker', 'web'].map((target) => `VOICEROOM_${target.toUpperCase()}_IMAGE=${image(target, tag)}`).join('\n') +
  '\n';

// A host with this stack and another VoiceRoom stack (prod and dev on one
// server). Docker and Git are fakes that record what the rollout asks of them.
function sharedHost(t: TestContext, inventoryFails = false, metadataFails = false, signaturesMatch = false) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'voice-room-deploy-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const bin = path.join(root, 'bin');
  const stack = path.join(root, 'dev');
  const other = path.join(root, 'prod');
  const home = path.join(root, 'home');
  const removed = path.join(root, 'removed');
  const pruned = path.join(root, 'pruned');
  const imageChanges = path.join(root, 'image-changes');
  fs.mkdirSync(bin);
  fs.mkdirSync(stack);
  fs.mkdirSync(home);
  fs.writeFileSync(path.join(stack, '.env'), `POSTGRES_PASSWORD=x\n${envOf('dev-previous')}`);

  // The other stack runs `prod-current`; its newest backup holds the release
  // before it, an older backup one more.
  const otherBackups = path.join(other, 'deploy-backups/ci');
  fs.mkdirSync(otherBackups, { recursive: true });
  fs.writeFileSync(path.join(other, '.env'), envOf('prod-current'));
  fs.writeFileSync(path.join(otherBackups, 'env-older'), envOf('prod-older'));
  fs.writeFileSync(path.join(otherBackups, 'env-newest'), envOf('prod-previous'));
  fs.utimesSync(path.join(otherBackups, 'env-older'), new Date('2026-11-01'), new Date('2026-11-01'));
  fs.utimesSync(path.join(otherBackups, 'env-newest'), new Date('2026-11-10'), new Date('2026-11-10'));

  const images = ['dev-new', 'dev-previous', 'dev-older', 'prod-current', 'prod-previous', 'prod-older'].flatMap(
    (tag) => ['api', 'worker', 'web'].map((target) => image(target, tag))
  );
  fs.writeFileSync(
    path.join(bin, 'docker'),
    `#!/bin/bash
case "$1 $2" in
  'run --rm') if [ "${signaturesMatch}" = true ] || [[ "$*" == *dev-new* ]]; then printf '%064d' 1; else printf '%064d' 2; fi ;;
  'compose exec')
    case "$*" in
      *version.json*) echo '{"version":"123456789"}' ;;
      *psql*) echo legacy ;;
      *) echo 'database dump' ;;
    esac ;;
  'compose config') if [ "$3" = --services ]; then printf '%s\\n' postgres migrate api caddy; fi ;;
  'info --format') echo / ;;
  'ps --all') ${inventoryFails ? 'exit 1' : `printf '%s\\n' ${JSON.stringify(stack)} ${JSON.stringify(other)} ${JSON.stringify(other)} ''`} ;;
  'image ls') printf '%s\\n' ${images.map((name) => JSON.stringify(name)).join(' ')} 'postgres:16-alpine' ;;
  'image inspect')
    if [ "$3" = --format ] && [ "$4" = '{{.Id}}' ]; then
      printf 'sha256:%064d\\n' 0
    else
      echo '[{"Config":{"Labels":{}},"RepoDigests":[]}]'
    fi ;;
  'pull --quiet'|'tag '*) printf '%s\\n' "$*" >> ${JSON.stringify(imageChanges)} ;;
  'image rm') shift 2; printf '%s\\n' "$@" >> ${JSON.stringify(removed)} ;;
  'image prune'|'builder prune') printf '%s\\n' "$*" >> ${JSON.stringify(pruned)} ;;
esac
exit 0
`,
    { mode: 0o755 }
  );
  fs.writeFileSync(
    path.join(bin, 'git'),
    `#!/bin/bash
[ "$1" = rev-parse ] && echo previous-commit
if [ "$1" = show ]; then
case "$2" in
*widget-release-capabilities.py)
cat <<'MANIFEST_HELPER'
${fs.readFileSync(path.resolve(import.meta.dirname, '../cd/widget-release-capabilities.py'), 'utf8')}
MANIFEST_HELPER
;;
*publish-client.sh) echo 'exit 0' ;;
*)
cat <<'WIDGET_HELPER'
${fs.readFileSync(path.resolve(import.meta.dirname, '../cd/widget-boundary-preflight.py'), 'utf8')}
WIDGET_HELPER
;;
esac
fi
exit 0
`,
    {
      mode: 0o755
    }
  );
  if (metadataFails) {
    fs.writeFileSync(
      path.join(bin, 'grep'),
      `#!/bin/bash
for arg in "$@"; do
  [ "$arg" != ${JSON.stringify(path.join(other, '.env'))} ] || exit 2
done
exec /bin/grep "$@"
`,
      { mode: 0o755 }
    );
  }

  const env = { ...process.env, HOME: home, PATH: [bin, process.env.PATH ?? ''].join(path.delimiter) };
  const run = (...digests: string[]) =>
    spawnSync(
      '/bin/bash',
      [
        deployScript,
        stack,
        'new-commit',
        image('api', 'dev-new'),
        image('worker', 'dev-new'),
        image('web', 'dev-new'),
        'all',
        ...digests
      ],
      { env, encoding: 'utf8' }
    );
  const maintain = () => spawnSync('/bin/bash', [maintenanceScript], { env, encoding: 'utf8' });
  const maintainDuringDeployment = () =>
    spawnSync(
      '/bin/bash',
      [
        '-c',
        'mkdir -p "$HOME/.cache/voiceroom" && flock "$HOME/.cache/voiceroom/deploy.lock" /bin/bash "$1"',
        '--',
        maintenanceScript
      ],
      { env, encoding: 'utf8' }
    );
  const removedImages = () => (fs.existsSync(removed) ? fs.readFileSync(removed, 'utf8').trim().split('\n') : []);
  const pruneCommands = () => (fs.existsSync(pruned) ? fs.readFileSync(pruned, 'utf8').trim().split('\n') : []);
  const imageCommands = () => fs.readFileSync(imageChanges, 'utf8').trim().split('\n');
  return {
    run,
    maintain,
    maintainDuringDeployment,
    removedImages,
    pruneCommands,
    imageCommands,
    env: () => fs.readFileSync(path.join(stack, '.env'), 'utf8')
  };
}

test(
  'rollback resolves the managed logging override using only profiles in the restored checkout',
  { skip: !linuxBash },
  (t) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'voice-room-profile-rollback-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const bin = path.join(root, 'bin');
    fs.mkdirSync(bin);
    const command = (name: string, script: string) =>
      fs.writeFileSync(path.join(bin, name), `#!/bin/bash\nset -eu\n${script}\n`, { mode: 0o755 });
    const base =
      [
        'services:',
        ...[
          'postgres',
          'migrate',
          'media-init',
          'api',
          'message-delivery',
          'notification-delivery',
          'media-processing',
          'media-maintenance',
          'media-reconciliation',
          'caddy',
          'livekit',
          'livekit-gate'
        ].map((name) => `  ${name}: {image: test}`)
      ].join('\n') + '\n';
    fs.writeFileSync(path.join(root, 'docker-compose.yml'), base);
    fs.writeFileSync(path.join(root, 'previous.yml'), base);
    fs.writeFileSync(path.join(root, 'next.yml'), base + '  umami: {image: test, profiles: [site-analytics]}\n');
    fs.copyFileSync(
      path.resolve(import.meta.dirname, '../../config/logging/compose.override.yml'),
      path.join(root, 'docker-compose.override.yml')
    );
    fs.writeFileSync(path.join(root, '.env'), envOf('previous') + 'COMPOSE_PROFILES=site-analytics\n');
    command('bash', 'exit 0'); // Installed logging gate and static publishers.
    command('python3', 'exit 0'); // Widget compatibility is independent of the model.
    command(
      'git',
      `case "$1" in
    rev-parse) echo previous-commit ;;
    checkout)
      if [[ "$4" == previous-commit ]]; then
        cp previous.yml docker-compose.yml
      else
        cp next.yml docker-compose.yml
      fi ;;
  esac`
    );
    command(
      'docker',
      `
    if [[ "$*" == "compose -f docker-compose.yml config --environment" ]]; then
      cat .env
      exit 0
    fi
    if [[ "$*" == "compose -f docker-compose.yml config --profiles" ]]; then
      if grep -q '^  umami:' docker-compose.yml; then echo site-analytics; fi
      exit 0
    fi
    if [[ "$1" == compose ]]; then
      profiles=\${COMPOSE_PROFILES-$(sed -n 's/^COMPOSE_PROFILES=//p' .env)}
      if ! grep -q '^  umami:' docker-compose.yml && grep -q '^  umami:' docker-compose.override.yml && [[ "$profiles" == site-analytics ]]; then
        echo 'installed override enables Umami without an image' >&2
        exit 1
      fi
      case "$2" in
        up)
          printf 'up profiles=%s\\n' "$profiles" >> calls
          if [[ "$*" == *--wait* ]]; then exit 1; fi ;;
        ps)
          if [[ "$*" == *livekit ]]; then printf '%064d\\n' 0; fi ;;
        exec) echo 'database dump' ;;
        config) if [[ "$*" == *--services ]]; then printf '%s\\n' postgres migrate api caddy; fi ;;
      esac
    elif [[ "$1" == inspect ]]; then
      echo syslog
    fi
  `
    );
    const result = spawnSync('/bin/bash', [deployScript, root, 'next-commit', 'test-api', 'test-worker', 'test-web'], {
      env: {
        ...process.env,
        COMPOSE_PROFILES: undefined,
        PATH: `${bin}${path.delimiter}${process.env.PATH ?? ''}`,
        REQUIRE_PERSISTENT_LOGS: '1'
      },
      encoding: 'utf8'
    });
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /restoring previous-commit/);
    assert.doesNotMatch(result.stderr, /rollback stack restoration failed|without an image/);
    assert.equal(fs.readFileSync(path.join(root, 'calls'), 'utf8'), 'up profiles=site-analytics\nup profiles=\n');
    assert.match(fs.readFileSync(path.join(root, '.env'), 'utf8'), /^COMPOSE_PROFILES=site-analytics$/m);
  }
);

test("scheduled maintenance preserves both stacks' current and previous release images", { skip: !linuxBash }, (t) => {
  const host = sharedHost(t);
  const result = host.run();
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^deployed new-commit$/m);
  assert.deepEqual(host.pruneCommands(), []);
  assert.deepEqual(host.removedImages(), []);
  const maintenance = host.maintain();
  assert.equal(maintenance.status, 0, maintenance.stderr);
  assert.deepEqual(host.pruneCommands(), ['image prune -f --filter until=72h', 'builder prune -af --filter until=72h']);
  assert.deepEqual(
    host.removedImages().sort(),
    ['dev-older', 'prod-older'].flatMap((tag) => ['api', 'worker', 'web'].map((target) => image(target, tag))).sort()
  );
});

test('a failed host inventory skips tagged-image cleanup', { skip: !linuxBash }, (t) => {
  const host = sharedHost(t, true);
  const result = host.maintain();
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /skipping tagged-image cleanup/);
  assert.deepEqual(host.removedImages(), []);
  assert.deepEqual(host.pruneCommands(), ['image prune -f --filter until=72h', 'builder prune -af --filter until=72h']);
});

test('maintenance skips while the shared deployment lock is held', { skip: !linuxBash }, (t) => {
  const host = sharedHost(t);
  const result = host.maintainDuringDeployment();
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Skipping Docker maintenance/);
  assert.deepEqual(host.removedImages(), []);
  assert.deepEqual(host.pruneCommands(), []);
});

test('unreadable neighboring release metadata skips tagged-image cleanup', { skip: !linuxBash }, (t) => {
  const host = sharedHost(t, false, true);
  const result = host.maintain();
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /skipping tagged-image cleanup/);
  assert.deepEqual(host.removedImages(), []);
});

test('only identical gate signatures reuse the running image', { skip: !linuxBash }, (t) => {
  for (const matches of [true, false]) {
    const host = sharedHost(t, false, false, matches);
    const result = host.run();
    assert.equal(result.status, 0, result.stderr);
    assert.ok(host.env().includes('VOICEROOM_GATE_IMAGE=' + (matches ? image('api', 'dev-previous') : '') + '\n'));
  }
});

test('a rollout pulls verified manifests by digest and preserves local rollback tags', { skip: !linuxBash }, (t) => {
  const host = sharedHost(t);
  const apiDigest = 'sha256:' + 'a'.repeat(64);
  const webDigest = 'sha256:' + 'b'.repeat(64);
  const imageId = 'sha256:' + '0'.repeat(64);
  const result = host.run(apiDigest, webDigest);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^deployed Web version 123456789$/m);
  assert.deepEqual(host.imageCommands(), [
    'pull --quiet ghcr.io/dazegg/voiceroom-api@' + apiDigest,
    'tag ' + imageId + ' ' + image('api', 'dev-new'),
    'pull --quiet ' + image('worker', 'dev-new'),
    'pull --quiet ghcr.io/dazegg/voiceroom-web@' + webDigest,
    'tag ' + imageId + ' ' + image('web', 'dev-new')
  ]);
  assert.equal(host.env().includes('VOICEROOM_WEB_IMAGE=' + image('web', 'dev-new')), true);
});
