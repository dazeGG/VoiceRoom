import assert from 'node:assert/strict';
import test from 'node:test';
import {
  FULL_SELECTION,
  fixtureSpecs,
  nightlyHealthy,
  workspaceEvidence,
  schedule,
  selectionDigest,
  shadowReport,
  verify,
  voiceFixture,
  type Selection
} from '../ci/verification-policy.mts';

const admin: Selection = { lanes: ['check-lane', 'check', 'test-web'], workspaces: ['admin'], groups: [] };
const empty: Selection = { lanes: [], workspaces: [], groups: [] };
const pr = { mode: 'scoped', event: 'pull_request', branch: 'develop', verified: false };
const push = { event: 'push', branch: 'develop', verified: false };

function evidence(selected: Selection, executed: Selection, verified = false) {
  const jobs: Record<string, { result: string; outputs?: Record<string, string> }> = {};
  jobs.changes = {
    result: 'success',
    outputs: {
      mode: 'scoped',
      selection: JSON.stringify(selected),
      verified: String(verified),
      digest: selectionDigest(selected)
    }
  };
  for (const lane of FULL_SELECTION.lanes) {
    jobs[lane] = { result: executed.lanes.includes(lane) ? 'success' : 'skipped' };
  }
  for (const [lane, items] of Object.entries({
    'test-web': executed.workspaces,
    'voice-join': executed.groups.filter((s) => voiceFixture(s) === 'voice'),
    'voice-features': executed.groups.filter((s) => voiceFixture(s) === 'voice-features'),
    'widget-smoke': executed.groups.filter((s) => s === 'widget'),
    'ui-audit': executed.groups.filter((s) => s === 'ui-audit'),
    'personal-smoke': executed.groups.filter((s) => s === 'personal')
  })) {
    jobs[lane] = { ...jobs[lane], result: jobs[lane]?.result ?? '', outputs: { completed: JSON.stringify(items) } };
  }
  return jobs;
}

test('main and an unverified push require the fixed full inventory, not even a successful empty plan', () => {
  for (const ctx of [{ ...pr, branch: 'main' }, push]) {
    assert.deepEqual(schedule(ctx, empty), FULL_SELECTION);
    assert.throws(() => verify(ctx.event, ctx.branch, evidence(empty, empty)), /expected success/);
    assert.equal(verify(ctx.event, ctx.branch, evidence(empty, FULL_SELECTION)).length, FULL_SELECTION.lanes.length);
    const missingWorkspace = evidence(empty, FULL_SELECTION);
    missingWorkspace['test-web'] = { result: 'success', outputs: { completed: '["admin","meet","web","widget"]' } };
    assert.throws(() => verify(ctx.event, ctx.branch, missingWorkspace), /missing completed/);
  }
});

test('develop accepts success with workspace proof and explicitly unselected skips', () => {
  const lines = verify(pr.event, pr.branch, evidence(admin, admin));
  assert.ok(lines.includes('test-web: success'));
  assert.ok(lines.includes('api-integration: intentional skip'));
});

test('the smoke and feature jobs separately own their groups on develop, main and full fallback', () => {
  const smoke: Selection = { lanes: ['voice-join'], groups: ['voice-core'], workspaces: [] };
  const features: Selection = { lanes: ['voice-features'], groups: ['voice-reactions'], workspaces: [] };
  for (const [selected, other] of [
    [smoke, features],
    [features, smoke]
  ] as const) {
    assert.deepEqual(schedule(pr, selected), selected);
    assert.throws(() => schedule(pr, { ...selected, lanes: other.lanes }), /Inconsistent/);
    const lines = verify(pr.event, pr.branch, evidence(selected, selected));
    for (const lane of other.lanes) assert.ok(lines.includes(lane + ': intentional skip'));
  }
  for (const ctx of [{ ...pr, branch: 'main' }, push]) {
    const jobs = evidence(empty, FULL_SELECTION);
    jobs['voice-features'] = { result: 'skipped' };
    assert.throws(() => verify(ctx.event, ctx.branch, jobs), /voice-features: expected success/);
    jobs['voice-features'] = { result: 'success', outputs: { completed: JSON.stringify(smoke.groups) } };
    assert.throws(() => verify(ctx.event, ctx.branch, jobs), /voice-features completed evidence/);
  }
});

test('no skip, failed/cancelled job, or missing result can stand in for expected success', () => {
  for (const result of ['skipped', 'failure', 'cancelled', '']) {
    const jobs = evidence(admin, admin);
    jobs['test-web'] = { result };
    assert.throws(() => verify(pr.event, pr.branch, jobs), /test-web: expected success/);
  }
  for (const lane of ['changes', 'test-web', 'voice-join']) {
    const jobs = evidence(admin, admin);
    const partial = Object.fromEntries(Object.entries(jobs).filter(([name]) => name !== lane));
    assert.throws(() => verify(pr.event, pr.branch, partial), /missing/i);
  }
  const jobs = evidence(admin, admin);
  jobs['voice-join'] = { result: 'failure' };
  assert.throws(() => verify(pr.event, pr.branch, jobs), /voice-join: expected skipped/);
});

test('group and workspace evidence must match exactly even when the parent job says success', () => {
  for (const [lane, completed] of [
    ['test-web', ''],
    ['voice-join', '["voice-core"]'],
    ['widget-smoke', '["widget","widget"]'],
    ['ui-audit', '[]'],
    ['personal-smoke', '["voice-core"]']
  ] as const) {
    const jobs = evidence(FULL_SELECTION, FULL_SELECTION);
    jobs[lane] = { result: 'success', outputs: { completed } };
    assert.throws(() => verify(pr.event, pr.branch, jobs), /completed evidence/);
  }
});

test('push hit reuses only proved app checks, and always demands fresh selected independent checks', () => {
  const selected = { ...admin, lanes: [...admin.lanes, 'static-publication', 'site', 'installer'] };
  const hit = schedule({ ...push, verified: true }, selected);
  assert.deepEqual(hit, { lanes: ['installer', 'site', 'static-publication'], groups: [], workspaces: [] });
  const jobs = evidence(selected, hit, true);
  assert.ok(verify(push.event, push.branch, jobs).includes('test-web: reused'));
  assert.throws(() => verify(push.event, push.branch, evidence(selected, hit)), /expected success/);
  for (const lane of hit.lanes) {
    assert.throws(
      () => verify(push.event, push.branch, { ...jobs, [lane]: { result: 'failure' } }),
      /expected success/
    );
  }
});

test('digest canonicalizes order, binds the exact verified scope, and rejects malformed membership', () => {
  const reversed = Object.fromEntries(
    Object.entries(FULL_SELECTION).map(([key, items]: [string, string[]]) => [key, [...items].reverse()])
  );
  assert.match(selectionDigest(admin), /^[a-f0-9]{64}$/);
  assert.equal(selectionDigest(FULL_SELECTION), selectionDigest(schedule(pr, reversed)));
  assert.notEqual(selectionDigest(admin), selectionDigest({ ...admin, workspaces: ['meet'] }));
  assert.notEqual(selectionDigest(admin), selectionDigest({ ...admin, lanes: [...admin.lanes, 'installer'] }));
  assert.notEqual(
    selectionDigest(FULL_SELECTION),
    selectionDigest({ ...FULL_SELECTION, groups: FULL_SELECTION.groups.filter((g) => g !== 'voice-chat') })
  );
  assert.throws(() => schedule(pr, { ...admin, groups: ['unknown'] }), /Invalid/);
  assert.throws(() => schedule(pr, { ...admin, workspaces: ['admin', 'admin'] }), /duplicate/);
  assert.throws(() => schedule(pr, { ...admin, lanes: ['check'] }), /Inconsistent/);
  const jobs = evidence(admin, admin);
  assert.ok(jobs.changes?.outputs);
  jobs.changes.outputs.digest = selectionDigest(FULL_SELECTION);
  assert.throws(() => verify(pr.event, pr.branch, jobs), /digest/);
});

test('current browser command expands only the selected spec groups on their own fixtures', () => {
  assert.deepEqual(fixtureSpecs('voice', ['voice-core', 'widget']), ['e2e/room-voice.spec.ts']);
  assert.deepEqual(fixtureSpecs('voice', ['voice-guest']), [
    'e2e/guest-account-cta.spec.ts',
    'e2e/mobile-room.spec.ts'
  ]);
  const smoke = fixtureSpecs('voice', FULL_SELECTION.groups);
  const features = fixtureSpecs('voice-features', FULL_SELECTION.groups);
  assert.equal(smoke.length, 11);
  assert.equal(features.length, 12);
  assert.equal(new Set([...smoke, ...features]).size, 23);
  const mixed = ['voice-reactions', 'voice-core', 'voice-new-year-decor'];
  assert.deepEqual(fixtureSpecs('voice', mixed), ['e2e/room-voice.spec.ts']);
  assert.deepEqual(fixtureSpecs('voice-features', mixed), ['e2e/new-year-decor.spec.ts', 'e2e/reactions.spec.ts']);
  assert.throws(() => fixtureSpecs('voice', ['voice-reactions']), /No selected specs/);
  assert.throws(() => fixtureSpecs('voice-features', ['voice-core']), /No selected specs/);
  assert.deepEqual(fixtureSpecs('widget', FULL_SELECTION.groups), [
    'e2e/widget-embed.spec.ts',
    'e2e/widget-media-boundary.spec.ts',
    'e2e/widget-reconnect.spec.ts'
  ]);
  assert.deepEqual(fixtureSpecs('personal', FULL_SELECTION.groups), ['e2e/meet.spec.ts']);
  assert.deepEqual(fixtureSpecs('ui-audit', FULL_SELECTION.groups), [
    'ui-audit-e2e/focus.spec.ts',
    'ui-audit-e2e/security-hardening-cache.spec.ts'
  ]);
  assert.throws(() => fixtureSpecs('voice', ['widget']), /No selected specs/);
});

test('nightly health is branch-specific, fresh and fails closed on red or unavailable evidence', () => {
  const now = Date.parse('2026-02-11T04:00:00Z');
  const green = {
    event: 'schedule',
    display_title: 'Nightly main',
    status: 'completed',
    conclusion: 'success',
    created_at: '2026-02-11T00:17:00Z'
  };
  const history = { workflow_runs: [green] };
  assert.ok(nightlyHealthy(history, 'main', now));
  assert.ok(!nightlyHealthy(history, 'develop', now));
  assert.ok(!nightlyHealthy(history, 'main', now + 36 * 3600000));
  assert.ok(!nightlyHealthy({}, 'main', now));
  assert.ok(!nightlyHealthy({ workflow_runs: [{ ...green, conclusion: 'failure' }, green] }, 'main', now));
  assert.ok(!nightlyHealthy({ workflow_runs: [{ ...green, event: 'workflow_dispatch' }] }, 'main', now));
});

test('release PRs can narrow only after shadow mode, audits always demand full evidence', () => {
  const main = { ...pr, branch: 'main' };
  assert.deepEqual(schedule(main, admin), { ...admin, lanes: [...admin.lanes].sort() });
  assert.ok(verify(pr.event, 'main', evidence(admin, admin)).includes('test-web: success'));
  for (const event of ['pull_request', 'schedule', 'workflow_dispatch']) {
    const jobs = evidence(admin, admin);
    if (jobs.changes?.outputs) jobs.changes.outputs.mode = 'shadow';
    assert.deepEqual(schedule({ ...main, event, mode: 'shadow' }, admin), FULL_SELECTION);
    assert.throws(() => verify(event, 'main', jobs), /expected success/);
    const full = evidence(admin, FULL_SELECTION);
    if (full.changes?.outputs) full.changes.outputs.mode = 'shadow';
    assert.equal(verify(event, 'main', full).length, FULL_SELECTION.lanes.length);
  }
});

test('workspace batches report only their own executed suites and account for every selected workspace', () => {
  const success = (...names: string[]) => ({ result: 'success', outputs: { completed: JSON.stringify(names) } });
  const skipped = { result: 'skipped' };
  const jobs = { 'web-main': skipped, 'web-packages': skipped, 'web-clients': success('admin') };
  assert.deepEqual(workspaceEvidence(jobs, admin), ['admin']);
  assert.deepEqual(
    workspaceEvidence(
      {
        'web-main': success('web'),
        'web-packages': success('ui-kit', 'call'),
        'web-clients': success('meet', 'widget', 'admin')
      },
      FULL_SELECTION
    ),
    FULL_SELECTION.workspaces
  );
  for (const bad of [skipped, success(), success('admin', 'admin'), success('call'), { result: 'failure' }])
    assert.throws(() => workspaceEvidence({ ...jobs, 'web-clients': bad }, admin));
  assert.throws(() => workspaceEvidence({ ...jobs, 'web-main': success('web') }, admin));
});

test('shadow comparison calls out failed omitted lanes and partially covered fixtures', () => {
  const jobs = evidence(admin, FULL_SELECTION);
  assert.ok(jobs.changes?.outputs);
  jobs.changes.outputs.mode = 'shadow';
  jobs['voice-join'] = { result: 'failure' };
  jobs['test-web'] = { result: 'failure' };
  const warnings = shadowReport(jobs).filter((line) => line.startsWith('::warning::'));
  assert.equal(warnings.length, 2);
  assert.ok(warnings.some((line) => line.includes('voice-join (excluded job)')));
  assert.ok(warnings.some((line) => line.includes('test-web (excluded cases') && line.includes('widget')));
  assert.throws(() => verify(pr.event, pr.branch, jobs));
});
