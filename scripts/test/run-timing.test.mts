import assert from 'node:assert/strict';
import test from 'node:test';
import { runTiming } from '../ci/run-timing.mts';

test('wall time, runner occupancy across retries and confirmed delivery have different clocks', () => {
  const at = (second: number) => new Date(second * 1000).toISOString();
  const run = { status: 'completed', created_at: at(0), updated_at: at(90), run_attempt: 2 };
  const item = (name: string, start: number, end: number, conclusion = 'success') => ({
    name,
    started_at: at(start),
    completed_at: at(end),
    conclusion
  });
  const first = {
    ...item('Deploy', 5, 50, 'failure'),
    run_attempt: 1,
    steps: [item('Check the public release endpoint', 40, 50, 'failure')]
  };
  const retry = {
    ...item('Deploy', 55, 90),
    run_attempt: 2,
    steps: [
      item('Roll out images', 55, 70),
      item('Check the public release endpoint', 70, 75),
      item('Post Run', 75, 90)
    ]
  };
  const result = runTiming(run, [
    { jobs: [first, item('Test', 10, 40), item('Other', 0, 0, 'skipped')] },
    { jobs: [retry] }
  ]);
  assert.equal(result.elapsedSeconds, 90);
  assert.equal(result.runnerSeconds, 110);
  assert.equal(result.initialWaitSeconds, 5);
  assert.equal(result.jobs[0]?.ready, undefined);
  assert.equal(result.jobs[2]?.ready, 75);
  assert.equal(result.jobs[2]?.seconds.cleanup, 15);
  assert.equal(result.jobs[2]?.seconds.rollout, 15);
  assert.throws(() => runTiming(run, []));
});
