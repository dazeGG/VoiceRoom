import { sql } from 'kysely';

export const FEEDBACK_AFTER_CALL_MS = 30 * 60_000;

/** Closed stays touching or overlapping any earlier stay belong to the same call. */
export const earlierVoiceEnd = sql<Date | null>`max(left_at) over (
  partition by room_id order by joined_at, id rows between unbounded preceding and 1 preceding
)`.as('earlier_end');

export const voiceCallNumber =
  sql<string>`sum(case when earlier_end is null or joined_at > earlier_end then 1 else 0 end)
  over (partition by room_id order by joined_at, id)`.as('call_no');

export function feedbackUntil(endedAt: number, nextStartedAt: number | null): number {
  const latest = endedAt + FEEDBACK_AFTER_CALL_MS;
  return nextStartedAt === null ? latest : Math.min(latest, Math.max(nextStartedAt, endedAt + 1));
}
