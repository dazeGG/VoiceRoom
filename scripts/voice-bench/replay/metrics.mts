// What a policy said against what was heard. All times are the listener's,
// from the start of the speech.

export interface Poll {
  atMs: number;
  /** Whether this poll's state shows the listener a warning. */
  warning: boolean;
}

export interface Stretch {
  fromMs: number;
  toMs: number;
}

export interface PolicyMetrics {
  /** From the first damaged speech to the first warning; null without damage or without a warning after it. */
  warnDelayMs: number | null;
  /** How long after the last damage the last warning stood: until the first poll that no longer warns. */
  clearDelayMs: number | null;
  /** Separate damaged stretches no warning answered, of all of them. */
  missed: number;
  stretches: number;
  /** Polls that warned with no damage in the poll itself (3 s), and in the five polls (15 s). */
  cleanWarnings: number;
  staleWarnings: number;
}

/** A warning answers damage heard up to two polls before it. */
const ANSWER_MS = 6000;

export function policyMetrics(polls: readonly Poll[], damage: readonly Stretch[]): PolicyMetrics {
  const first = damage[0]?.fromMs;
  const last = damage.reduce((end, d) => Math.max(end, d.toMs), 0);
  const warned = polls.filter((poll) => poll.warning);
  const afterFirst = first === undefined ? undefined : warned.find((poll) => poll.atMs >= first);
  const lastWarning = warned.at(-1);
  let clearDelayMs: number | null = null;
  if (afterFirst && lastWarning) {
    const cleared = polls.find((poll) => poll.atMs > lastWarning.atMs && poll.atMs >= last);
    clearDelayMs = lastWarning.atMs < last ? 0 : cleared ? cleared.atMs - last : null;
  }
  // Damage less than a poll apart is one incident.
  const stretches: Stretch[] = [];
  for (const d of damage) {
    const previous = stretches.at(-1);
    if (previous && d.fromMs - previous.toMs < 3000) previous.toMs = Math.max(previous.toMs, d.toMs);
    else stretches.push({ fromMs: d.fromMs, toMs: d.toMs });
  }
  const hurt = (from: number, to: number) => damage.some((d) => d.toMs > from && d.fromMs < to);
  return {
    warnDelayMs: afterFirst && first !== undefined ? afterFirst.atMs - first : null,
    clearDelayMs,
    missed: stretches.filter((s) => !warned.some((p) => p.atMs >= s.fromMs && p.atMs <= s.toMs + ANSWER_MS)).length,
    stretches: stretches.length,
    cleanWarnings: warned.filter((p) => !hurt(p.atMs - 3000, p.atMs)).length,
    staleWarnings: warned.filter((p) => !hurt(p.atMs - 15_000, p.atMs)).length
  };
}

export interface Range {
  min: number;
  median: number;
  max: number;
  /** How many runs had a value; the rest had none (no warning, never cleared). */
  n: number;
}

export function rangeOf(values: readonly (number | null)[]): Range | null {
  const sorted = values.filter((v): v is number => v !== null).sort((a, b) => a - b);
  const min = sorted[0];
  const median = sorted[Math.floor(sorted.length / 2)];
  const max = sorted.at(-1);
  if (min === undefined || median === undefined || max === undefined) return null;
  return { min, median, max, n: sorted.length };
}
