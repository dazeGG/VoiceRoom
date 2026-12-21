import {
  CALL_FEEDBACK_CONTEXT_MAX_POLLS,
  CALL_FEEDBACK_CONTEXT_WINDOW_MS,
  CallFeedbackContextPoll,
  type CallFeedbackContext
} from '@voiceroom/shared/contracts/feedback';
import { Value } from 'typebox/value';

type Poll = Omit<CallFeedbackContextPoll, 'beforeEndMs'>;

/** Bounded by time and count. The fixed, bounded poll schema times the cap fits the upload byte limit. */
export function createCallFeedbackContextRing() {
  const polls: { at: number; poll: Poll }[] = [];
  let lastOverflowAt = -Infinity;

  function clear(): void {
    polls.length = 0;
    lastOverflowAt = -Infinity;
  }

  function prune(now: number): void {
    const earliest = now - CALL_FEEDBACK_CONTEXT_WINDOW_MS;
    while ((polls[0]?.at ?? Infinity) < earliest) polls.shift();
  }

  function record(poll: Poll, now: number): void {
    prune(now);
    if (poll.rttMs === null && poll.jitterBufferMs === null && poll.uplink === null && poll.mic === null) return;
    if (!Value.Check(CallFeedbackContextPoll, { ...poll, beforeEndMs: 0 })) return;
    if (polls.length === CALL_FEEDBACK_CONTEXT_MAX_POLLS) lastOverflowAt = polls.shift()?.at ?? lastOverflowAt;
    polls.push({ at: now, poll });
  }

  function finish(now: number): CallFeedbackContext | null {
    prune(now);
    const snapshot: CallFeedbackContext | null = polls.length
      ? {
          version: 1,
          overflow: lastOverflowAt >= now - CALL_FEEDBACK_CONTEXT_WINDOW_MS,
          polls: polls.map(({ at, poll }) => ({ ...poll, beforeEndMs: Math.round(now - at) }))
        }
      : null;
    clear();
    return snapshot;
  }

  return { record, finish, clear };
}
