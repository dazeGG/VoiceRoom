import assert from 'node:assert/strict';
import test from 'node:test';
import { Value } from 'typebox/value';
import { CallFeedbackContextBody, CallFeedbackReceipt } from '../src/contracts/feedback.ts';
import { Done } from '../src/contracts/http.ts';

test('ordinary feedback receipts work across API and client upgrades', () => {
  const legacy = { ok: true };
  const current = { ...legacy, feedbackId: '4f05b8f5-2105-4e51-95ec-91b5e5ad5f00' };
  assert.ok(Value.Check(CallFeedbackReceipt, legacy));
  assert.ok(Value.Check(Done, current));
});

test('call feedback context accepts bounded numeric snapshots and refuses unrecognized fields', () => {
  const poll = { beforeEndMs: 2000, receiveEngine: 'native', rttMs: null, jitterBufferMs: 30, uplink: null, mic: null };
  const context = { version: 1, overflow: false, polls: [poll] };
  const body = {
    feedbackId: '4f05b8f5-2105-4e51-95ec-91b5e5ad5f00',
    clientId: 'b3fd2da0-6aa7-4899-b8f7-7d4be128cf05',
    endedAgoMs: 10_000,
    context
  };
  assert.ok(Value.Check(CallFeedbackContextBody, body));
  assert.ok(!Value.Check(CallFeedbackContextBody, { ...body, endedAgoMs: 300_001 }));
  const tooManyPolls = Array.from({ length: 21 }, () => poll);
  assert.ok(!Value.Check(CallFeedbackContextBody, { ...body, context: { ...context, polls: tooManyPolls } }));
  assert.ok(
    !Value.Check(CallFeedbackContextBody, { ...body, context: { ...context, polls: [{ ...poll, samples: [] }] } })
  );
});
