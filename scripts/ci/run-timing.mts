import { execFileSync } from 'node:child_process';
import { isArray, isRecord } from '../../packages/shared/src/guards.ts';

function timestamp(value: unknown) {
  const ms = typeof value === 'string' ? Date.parse(value) : NaN;
  if (!Number.isFinite(ms)) throw new Error('Missing Actions timestamp');
  return ms / 1000;
}

function phase(name: string) {
  if (/^Post |prune|clean.?up|remove .*resources/i.test(name)) return 'cleanup';
  if (/public release|publicly served/i.test(name)) return 'probe';
  if (/roll out|publish client files|publish static/i.test(name)) return 'rollout';
  if (/npm ci|install|checkout|setup|set up|start the|docker pull/i.test(name)) return 'setup';
  if (/build|publish|promote|extract/i.test(name)) return 'build';
  if (/test|exercise|coverage|proof|check|verify/i.test(name)) return 'verification';
  return 'other';
}

// Sum runner occupancy separately from wall time. Time before a job becomes
// eligible can include dependencies, environment approval and runner queue.
export function runTiming(run: unknown, pages: unknown) {
  if (!isRecord(run) || run.status !== 'completed' || !isArray(pages)) throw new Error('Expected a completed run');
  const start = timestamp(run.created_at);
  const end = timestamp(run.updated_at);
  const jobs: Array<{
    name: string;
    attempt: unknown;
    result: unknown;
    startOffset: number;
    duration: number;
    seconds: Record<ReturnType<typeof phase>, number>;
    ready: number | undefined;
    reusedDeliveryBuild: boolean | undefined;
  }> = [];
  for (const page of pages) {
    if (!isRecord(page) || !isArray(page.jobs)) throw new Error('Missing job inventory');
    for (const job of page.jobs) {
      if (!isRecord(job) || typeof job.name !== 'string') throw new Error('Invalid job');
      if (job.conclusion === 'skipped' || !job.started_at || !job.completed_at) continue;
      const began = timestamp(job.started_at);
      const duration = timestamp(job.completed_at) - began;
      if (duration < 0) throw new Error('Invalid job timing');
      const seconds = { setup: 0, verification: 0, build: 0, rollout: 0, probe: 0, cleanup: 0, other: 0 };
      let ready: number | undefined;
      let reuse = false;
      for (const step of isArray(job.steps) ? job.steps : []) {
        if (
          !isRecord(step) ||
          typeof step.name !== 'string' ||
          step.conclusion === 'skipped' ||
          !step.started_at ||
          !step.completed_at
        )
          continue;
        const key = phase(step.name);
        seconds[key] += timestamp(step.completed_at) - timestamp(step.started_at);
        if (key === 'probe' && step.conclusion === 'success') ready = timestamp(step.completed_at) - start;
        if (step.name === 'Build and publish') reuse = false;
        if (step.name === 'Look for a trusted build' && step.conclusion === 'success') reuse = true;
      }
      jobs.push({
        name: job.name,
        attempt: job.run_attempt,
        result: job.conclusion,
        startOffset: began - start,
        duration,
        seconds,
        ready,
        reusedDeliveryBuild: reuse && job.conclusion === 'success' ? true : undefined
      });
    }
  }
  if (!jobs.length) throw new Error('No timed jobs');
  return {
    run: run.id,
    attempts: run.run_attempt,
    elapsedSeconds: end - start,
    initialWaitSeconds: Math.min(...jobs.map((job) => job.startOffset)),
    runnerSeconds: jobs.reduce((sum, job) => sum + job.duration, 0),
    jobs
  };
}

if (import.meta.main) {
  const [, , repo, ...ids] = process.argv;
  if (!repo || !/^[\w.-]+\/[\w.-]+$/.test(repo) || !ids.length || ids.some((id) => !/^\d+$/.test(id)))
    throw new Error('Usage: node scripts/ci/run-timing.mts owner/repo run-id [run-id ...]');
  const api = (...args: string[]): unknown =>
    JSON.parse(execFileSync('gh', ['api', ...args], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }));
  for (const id of ids) {
    const path = 'repos/' + repo + '/actions/runs/' + id;
    console.log(
      JSON.stringify(runTiming(api(path), api('--paginate', '--slurp', path + '/jobs?per_page=100&filter=all')))
    );
  }
}
