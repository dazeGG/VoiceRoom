import { expect, test } from 'vitest';
import {
  CALL_FEEDBACK_CONTEXT_MAX_BYTES,
  CALL_FEEDBACK_CONTEXT_MAX_POLLS,
  CALL_FEEDBACK_CONTEXT_WINDOW_MS,
  type CallFeedbackContextPoll
} from '@voiceroom/shared/contracts/feedback';
import { createCallFeedbackContextRing } from '@/features/call-feedback/call-feedback-context';

const poll: Omit<CallFeedbackContextPoll, 'beforeEndMs'> = {
  receiveEngine: 'browser',
  rttMs: 600_000,
  jitterBufferMs: 600_000,
  uplink: { packets: 2_147_483_647, lost: 2_147_483_647 },
  mic: { expectedMs: 600_000, deliveredMs: 600_000 }
};

test('a long call retains only recent bounded counts and marks capacity overflow', () => {
  const ring = createCallFeedbackContextRing();
  for (let at = 0; at < 600_000; at += 1000) ring.record(poll, at);
  const context = ring.finish(600_000);
  expect(context?.overflow).toBe(true);
  expect(context?.polls).toHaveLength(CALL_FEEDBACK_CONTEXT_MAX_POLLS);
  expect(context?.polls[0]?.beforeEndMs).toBe(CALL_FEEDBACK_CONTEXT_MAX_POLLS * 1000);
  expect(context?.polls.at(-1)?.beforeEndMs).toBe(1000);
  expect(JSON.stringify(context).length).toBeLessThan(CALL_FEEDBACK_CONTEXT_MAX_BYTES);
  expect(ring.finish(600_001)).toBeNull();
});

test('idle intervals and unavailable or malformed polls leave no attachment', () => {
  const ring = createCallFeedbackContextRing();
  ring.record(poll, 0);
  ring.record({ ...poll, rttMs: -1 }, CALL_FEEDBACK_CONTEXT_WINDOW_MS);
  ring.record(
    { receiveEngine: 'native', rttMs: null, jitterBufferMs: null, uplink: null, mic: null },
    CALL_FEEDBACK_CONTEXT_WINDOW_MS
  );
  expect(ring.finish(CALL_FEEDBACK_CONTEXT_WINDOW_MS + 1)).toBeNull();
  ring.record({ ...poll, receiveEngine: 'native' }, 100_000);
  ring.record(poll, 103_000);
  expect(ring.finish(106_000)?.polls.map(({ receiveEngine }) => receiveEngine)).toEqual(['native', 'browser']);
});
