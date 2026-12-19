import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { Type, type Static } from 'typebox';
import { Value } from 'typebox/value';
import { parse } from 'yaml';
import { FULL_SELECTION } from '../ci/verification-policy.mts';
import { CI_BUNDLES } from '../coverage/run-g08.mts';

const JobSchema = Type.Object({
  name: Type.Optional(Type.String()),
  with: Type.Optional(Type.Record(Type.String(), Type.Unknown())),
  permissions: Type.Optional(Type.Record(Type.String(), Type.String())),
  needs: Type.Optional(Type.Union([Type.String(), Type.Array(Type.String())])),
  if: Type.Optional(Type.String()),
  env: Type.Optional(Type.Record(Type.String(), Type.String())),
  strategy: Type.Optional(Type.Object({ matrix: Type.Optional(Type.Unknown()) })),
  services: Type.Optional(Type.Record(Type.String(), Type.Unknown())),
  steps: Type.Optional(
    Type.Array(
      Type.Object({
        name: Type.Optional(Type.String()),
        run: Type.Optional(Type.String()),
        uses: Type.Optional(Type.String()),
        with: Type.Optional(Type.Record(Type.String(), Type.Unknown()))
      })
    )
  )
});
type Job = Static<typeof JobSchema>;

const root = path.resolve(import.meta.dirname, '../..');
const workflow = Value.Parse(
  Type.Object({
    on: Type.Object({ schedule: Type.Array(Type.Object({ cron: Type.String() })), workflow_dispatch: Type.Null() }),
    jobs: Type.Record(Type.String(), JobSchema)
  }),
  parse(readFileSync(path.join(root, '.github/workflows/ci.yml'), 'utf8'))
);

function job(id: string): Job {
  const found = workflow.jobs[id];
  assert.ok(found, `ci.yml has no job ${id}`);
  return found;
}

function needs(id: string): string[] {
  const value = job(id).needs ?? [];
  return Array.isArray(value) ? value : [value];
}

// These are deployment-configuration contracts. Outcome semantics are exercised
// in verification-policy.test.mts; keep this suite about edges and reachability.
function survivesSkippedAncestors(id: string) {
  assert.match(job(id).if ?? '', /always\(\)|!cancelled\(\)/, id);
}

test('the final policy can inspect every lane even after skips, failures and cancellation', () => {
  assert.equal(job('policy').name, 'Git Flow policy');
  assert.deepEqual(needs('policy').toSorted(), ['changes', ...FULL_SELECTION.lanes].sort());
  assert.equal(job('policy').if, 'always()');
  for (const [id, name] of Object.entries({
    check: 'Lint, typecheck & build',
    test: 'API tests',
    'test-web': 'Web tests',
    'voice-join': 'Voice room join smoke',
    'goal-g05': 'G05 strict LiveKit gate proof'
  }))
    assert.equal(job(id).name, name);
});

test('the verified marker follows policy on same-repository develop and main PRs', () => {
  assert.deepEqual(needs('record-app-checks').toSorted(), ['changes', 'policy']);
  survivesSkippedAncestors('record-app-checks');
  const condition = job('record-app-checks').if ?? '';
  for (const input of [
    "github.base_ref == 'develop'",
    "github.base_ref == 'main'",
    'github.event.pull_request.head.repo.full_name',
    'needs.policy.result'
  ])
    assert.ok(condition.includes(input), input);
});

test('the UI audit uses a single runner independently of the Voice Compose stack', () => {
  assert.deepEqual(needs('ui-audit'), ['changes']);
  assert.equal(job('ui-audit').strategy?.matrix, undefined);
});

test('both Voice fixtures can start directly after routing, each on its own runner', () => {
  for (const [id, fixture] of [
    ['voice-join', 'voice'],
    ['voice-features', 'voice-features']
  ] as const) {
    assert.deepEqual(needs(id), ['changes']);
    assert.equal(job(id).env?.FIXTURE, fixture);
    assert.equal(job(id).strategy?.matrix, undefined);
  }
  assert.equal(job('voice-features').name, 'Voice feature journeys');
  assert.equal(job('voice-join').env?.E2E_REAL_REACTIONS, undefined);
});

test('client artifacts build beside the images behind the same gate', () => {
  assert.ok(!needs('client-artifacts').includes('images'));
  assert.deepEqual(needs('client-artifacts'), needs('images'));
  assert.equal(job('client-artifacts').if, job('images').if);
  assert.deepEqual(needs('deploy-dev').toSorted(), ['client-artifacts', 'images']);
});

test('the required check name waits for every check lane', () => {
  assert.ok(needs('check').includes('check-lane'));
  survivesSkippedAncestors('check');
});

const producers = ['api-unit', 'api-integration'];

test('only the API integration lane provisions the production Umami image before running tests', () => {
  const integration = job('api-integration');
  const steps = integration.steps ?? [];
  const start = steps.findIndex(({ name }) => name === 'Start the pinned Umami integration service');
  const coverage = steps.findIndex(({ name }) => name === 'Collect raw V8 coverage for assigned tests');
  assert.ok(start >= 0 && coverage > start);
  const image = readFileSync(path.join(root, 'docker-compose.yml'), 'utf8').match(
    /image: (ghcr\.io\/umami-software\/umami:[^\s]+)/
  )?.[1];
  assert.ok(image);
  assert.ok(steps[start]?.run?.includes(image));
  assert.match(steps[start]?.run ?? '', /--health-cmd .*\/api\/heartbeat/);
  for (const role of ['owner', 'reader', 'retention']) {
    assert.match(steps[start]?.run ?? '', new RegExp(`CREATE ROLE umami_${role} LOGIN`));
  }
  for (const key of [
    'TEST_UMAMI_ORIGIN',
    'TEST_UMAMI_DATABASE_URL',
    'TEST_UMAMI_READER_DATABASE_URL',
    'TEST_UMAMI_RETENTION_DATABASE_URL'
  ]) {
    assert.ok(integration.env?.[key], key);
    assert.equal(job('api-unit').env?.[key], undefined);
  }
  assert.ok(!job('api-unit').steps?.some(({ name }) => name === steps[start]?.name));
});

test('only integration waits for PostgreSQL; every raw bundle reaches the protected API check', () => {
  const aggregate = job('test');
  assert.equal(aggregate.name, 'API tests');
  assert.deepEqual(needs('test').toSorted(), [...producers, 'changes'].sort());
  assert.match(aggregate.if ?? '', /!cancelled\(\)/);
  assert.deepEqual(Object.keys(job('api-unit').services ?? {}), []);
  assert.equal(job('api-unit').env?.TEST_DATABASE_URL, undefined);
  assert.ok(job('api-integration').services?.postgres);
  assert.ok(job('api-integration').env?.TEST_DATABASE_URL);

  const matrix = Value.Parse(
    Type.Object({ fixture: Type.Array(Type.String()) }),
    job('api-integration').strategy?.matrix
  );
  assert.deepEqual(matrix.fixture, CI_BUNDLES.slice(1));
  const uploads = producers.flatMap((id) => {
    assert.deepEqual(needs(id), ['changes']);
    const fixture = job(id).env?.FIXTURE;
    assert.equal(fixture, id === 'api-unit' ? 'unit' : '${{ matrix.fixture }}');
    const steps = job(id).steps?.filter((step) => step.uses?.startsWith('actions/upload-artifact@'));
    assert.equal(steps?.length, 1);
    return (id === 'api-unit' ? ['unit'] : matrix.fixture).map((bundle) =>
      String(steps[0]?.with?.name).replace('${{ env.FIXTURE }}', bundle)
    );
  });
  assert.equal(new Set(uploads).size, CI_BUNDLES.length);
  const downloads = aggregate.steps?.filter((step) => step.uses?.startsWith('actions/download-artifact@'));
  assert.deepEqual(downloads?.map((step) => step.with?.name).sort(), uploads.sort());
});

test('publication requires a successful push policy and independent component intent', () => {
  for (const [id, intent] of Object.entries({
    images: 'app',
    'client-artifacts': 'app',
    'deploy-site-dev': 'site',
    'deploy-docs-dev': 'docs'
  })) {
    assert.ok(needs(id).includes('policy') && needs(id).includes('changes'));
    survivesSkippedAncestors(id);
    const guard = job(id).if ?? '';
    for (const input of [
      "github.event_name == 'push'",
      "needs.policy.result == 'success'",
      `needs.changes.outputs.${intent} == 'true'`
    ])
      assert.ok(guard.includes(input), id + ' must require ' + input);
  }
});

test('nightly and manual verification pin every producer and never publish or deploy', () => {
  assert.deepEqual(
    workflow.on.schedule.map((entry) => entry.cron),
    ['17 0 * * *', '47 0 * * *']
  );
  for (const id of ['policy', ...FULL_SELECTION.lanes, 'web-main', 'web-clients', 'web-packages']) {
    assert.ok(!Object.values(job(id).permissions ?? {}).includes('write'), id);
    if (['site', 'docs'].includes(id)) assert.equal(job(id).with?.revision, '${{ needs.changes.outputs.audit_sha }}');
    else if (id !== 'check') {
      const checkout = job(id).steps?.find((step) => step.uses?.startsWith('actions/checkout@'));
      assert.equal(checkout?.with?.ref, '${{ needs.changes.outputs.audit_sha }}', id);
    }
  }
  for (const id of ['images', 'client-artifacts', 'deploy-dev', 'deploy-site-dev', 'deploy-docs-dev'])
    assert.ok(job(id).if?.includes("github.event_name == 'push'"), id);
  assert.deepEqual(needs('deploy-clients-dev'), ['deploy-dev']);
});

test('Web tests aggregate all independent workspace producers, including partial runs', () => {
  survivesSkippedAncestors('test-web');
  assert.deepEqual(needs('test-web').sort(), ['changes', 'web-clients', 'web-main', 'web-packages']);
  for (const id of ['web-clients', 'web-main', 'web-packages']) assert.deepEqual(needs(id), ['changes']);
});
