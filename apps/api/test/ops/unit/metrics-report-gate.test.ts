import assert from 'node:assert/strict';
import test from 'node:test';
import { createReportGate } from '../../../src/domains/admin/metrics-report-gate.service.ts';

const turn = () => new Promise((resolve) => setImmediate(resolve));

/** Reports that finish only when the test says so. */
function builder() {
  const started: string[] = [];
  const open = new Map<string, PromiseWithResolvers<string>>();
  return {
    started,
    build: (name: string) => () => {
      started.push(name);
      const report = Promise.withResolvers<string>();
      open.set(name, report);
      return report.promise;
    },
    finish: async (name: string) => {
      open.get(name)?.resolve(name);
      await turn();
    },
    fail: async (name: string) => {
      open.get(name)?.reject(new Error(name));
      await turn();
    }
  };
}

test('different reports are built one after another', async () => {
  const gate = createReportGate<string>();
  const { started, build, finish } = builder();
  const first = gate('a', build('a'));
  const second = gate('b', build('b'));
  await turn();
  assert.deepEqual(started, ['a']);
  await finish('a');
  assert.deepEqual(started, ['a', 'b']);
  await finish('b');
  assert.deepEqual(await Promise.all([first, second]), ['a', 'b']);
});

test('equal requests share one report, which is kept until it expires', async () => {
  let now = 0;
  const gate = createReportGate<string>({ keepMs: 1000, now: () => now });
  const { started, build, finish } = builder();
  const both = [gate('a', build('first')), gate('a', build('second'))];
  await turn();
  await finish('first');
  assert.deepEqual(await Promise.all(both), ['first', 'first']);
  now = 999;
  assert.equal(await gate('a', build('third')), 'first');
  assert.deepEqual(started, ['first']);
  now = 1000;
  const renewed = gate('a', build('fourth'));
  await turn();
  await finish('fourth');
  assert.equal(await renewed, 'fourth');
});

test('a full queue refuses a new report but still serves the pending ones', async () => {
  const gate = createReportGate<string>({ maxWaiting: 1 });
  const { started, build, finish } = builder();
  const first = gate('a', build('a'));
  const second = gate('b', build('b'));
  await assert.rejects(gate('c', build('c')), { statusCode: 503 });
  const joined = gate('b', build('again'));
  await turn();
  await finish('a');
  const third = gate('c', build('c'));
  await finish('b');
  await finish('c');
  assert.deepEqual(await Promise.all([first, second, joined, third]), ['a', 'b', 'b', 'c']);
  assert.deepEqual(started, ['a', 'b', 'c']);
});

test('a failed report is not kept and does not block the next one', async () => {
  const gate = createReportGate<string>();
  const { build, finish, fail } = builder();
  const failed = assert.rejects(gate('a', build('broken')), /broken/);
  const next = gate('b', build('b'));
  await turn();
  await fail('broken');
  await failed;
  await finish('b');
  assert.equal(await next, 'b');
  const retried = gate('a', build('a'));
  await turn();
  await finish('a');
  assert.equal(await retried, 'a');
});

test('a new report takes the place of an expired one first, then of the oldest', async () => {
  let now = 0;
  const gate = createReportGate<string>({ keepMs: 1000, maxKept: 2, now: () => now });
  const built: string[] = [];
  const read = (name: string) =>
    gate(name, () => {
      built.push(name);
      return Promise.resolve(name);
    });
  await read('a');
  now = 500;
  await read('b');
  now = 1000;
  await read('c');
  await read('b');
  assert.deepEqual(built, ['a', 'b', 'c']);
  await read('d');
  await read('c');
  await read('b');
  assert.deepEqual(built, ['a', 'b', 'c', 'd', 'b']);
});
