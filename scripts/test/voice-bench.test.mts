import test from 'node:test';
import assert from 'node:assert/strict';
import { matrix, shuffled, summarize } from '../voice-bench/trials.mts';
import { runTrackingBench } from '../voice-bench/tracking-bench.mts';

test('matrix pairs clean and equal loss patterns across activity and holdout', () => {
  const trials = matrix();
  assert.equal(trials.length, 18);
  for (const split of ['development', 'holdout'])
    for (const activity of ['continuous', 'intermittent', 'sparse']) {
      const group = trials.filter((trial) => trial.split === split && trial.activity === activity);
      assert.deepEqual(
        group.map((trial) => trial.pattern),
        ['clean', 'spread', 'burst']
      );
      assert.equal(group[0]?.lost, 0);
      assert.equal(group[1]?.lost, group[2]?.lost);
      assert.ok((group[1]?.gaps ?? 0) > (group[2]?.gaps ?? Infinity));
    }
  assert.deepEqual(
    shuffled([1, 2, 3], () => 0),
    [2, 3, 1]
  );
});

test('summaries retain missing ratings and synthetic tracker runs', () => {
  assert.deepEqual(summarize([{ rating: null, intelligibility: '2', interruptions: null }]), {
    trials: 1,
    rated: 0,
    intelligibilityRated: 1,
    interruptionsRated: 0
  });
  assert.equal(runTrackingBench(3, 2).reports, 6);
  assert.throws(() => runTrackingBench(1, 2));
});
