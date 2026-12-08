import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { Type } from 'typebox';
import { checked } from '../../helpers/checked.ts';

const ReplayReport = Type.Object({
  goal: Type.String(),
  cases: Type.Array(Type.Object({ tokenId: Type.Unknown() }))
});

const repositoryRoot = path.resolve(import.meta.dirname, '../../../../..');
const patchedImage =
  'ghcr.io/dazegg/livekit-server:v1.13.11-vr.1@sha256:637c3df899b897110a93be2fe0eb1efd6dce5c4057cb50ae30fd6613d6277091';

test('G04-A01 replay harness pins patched LiveKit and records same-token baseline reconnects', async () => {
  const compose = fs.readFileSync(path.join(repositoryRoot, 'docker-compose.lkv.yml'), 'utf8');
  assert.ok(compose.split(/\r?\n/).includes(`    image: ${patchedImage}`));
  assert.match(compose, /partition-proxy/);

  const { LIVEKIT_REPLAY_IMAGE, runReplayScenario } =
    await import('../../../../../scripts/lkv/run-replay-scenario.mts');
  const report = runReplayScenario();

  assert.equal(LIVEKIT_REPLAY_IMAGE, patchedImage);
  assert.equal(report.livekit.image, patchedImage);
  assert.equal(report.livekit.version, 'v1.13.11-vr.1');
  assert.equal(report.token.claims.video.roomJoin, true);
  assert.equal(report.summary.sameTokenReconnectAccepted, true);
  assert.equal(report.summary.strictInvalidationProven, false);

  const requiredActions = new Set(['removeParticipant', 'permissionChange', 'banOrLeaveInApp']);
  for (const action of requiredActions) {
    const row = report.cases.find((entry) => entry.action === action);
    assert.ok(row, `missing ${action}`);
    assert.equal(row.outcome, 'same-token-reconnect-accepted');
    assert.equal(row.tokenId, report.token.tokenId);
  }
});

test('G04-A02 replay harness covers restart, partition and clock skew fixtures', async () => {
  const { buildReplayTopologyCommand } = await import('../../../../../scripts/lkv/start-replay-topology.mts');
  const { createPartitionProxy } = await import('../../../../../scripts/lkv/partition-proxy.mts');
  const { collectReplayEvidence } = await import('../../../../../scripts/lkv/collect-replay-evidence.mts');
  const { runReplayScenario } = await import('../../../../../scripts/lkv/run-replay-scenario.mts');

  const command = buildReplayTopologyCommand({ detach: true });
  assert.deepEqual(command.args, ['compose', '-f', 'docker-compose.lkv.yml', 'up', '-d']);
  assert.equal(command.env.LIVEKIT_REPLAY_IMAGE, patchedImage);

  const proxy = createPartitionProxy({ listenPort: 0, targetHost: '127.0.0.1', targetPort: 9 });
  proxy.setMode('partitioned');
  assert.equal(proxy.state.mode, 'partitioned');
  proxy.setMode('open');
  assert.equal(proxy.state.mode, 'open');

  const report = runReplayScenario();
  const actions = new Set(report.cases.map((entry) => entry.action));
  assert.ok(actions.has('livekitRestart'));
  assert.ok(actions.has('partitionProxyDropThenHeal'));
  assert.ok(actions.has('clockSkewWithinTokenWindow'));

  const evidence = collectReplayEvidence({ scenario: report, producedAt: '2026-07-20T00:00:00.000Z' });
  assert.match(evidence.scenarioDigest, /^sha256:[a-f0-9]{64}$/);
  assert.equal(evidence.scenario.summary.sameTokenReconnectAccepted, true);
});

test('G04 replay scenario CLI emits deterministic JSON', () => {
  const result = spawnSync(process.execPath, ['scripts/lkv/run-replay-scenario.mts', '--json'], {
    cwd: repositoryRoot,
    encoding: 'utf8'
  });
  assert.equal(result.status, 0, result.stderr);
  const report = checked(ReplayReport, JSON.parse(result.stdout), 'replay report');
  assert.equal(report.goal, 'G04');
  assert.equal(report.cases.length, 6);
  assert.equal(new Set(report.cases.map((entry) => entry.tokenId)).size, 1);
});
