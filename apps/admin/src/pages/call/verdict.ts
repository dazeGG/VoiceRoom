import type { VoiceMinute, VoiceMinuteHeard } from '@voiceroom/shared/contracts/admin';
import { CONCEALMENT_THRESHOLDS, NETWORK_THRESHOLDS } from '@voiceroom/shared/network-quality';
import { VOICE_CODEC_DELAY_MS, VOICE_THRESHOLDS } from '@voiceroom/shared/voice-quality';

export const RTT_LIMIT_MS = NETWORK_THRESHOLDS.unstable.rttMs;
export const LOSS_LIMIT_PCT = NETWORK_THRESHOLDS.unstable.lossPct;
export const CONCEALED_LIMIT_PCT = CONCEALMENT_THRESHOLDS.noticeablePct;
export const DELAY_LIMIT_MS = VOICE_THRESHOLDS.unstable.mouthToEarMs;

export type VerdictTone = 'success' | 'warning' | 'danger' | 'neutral';

export interface Verdict {
  title: string;
  text: string;
  tone: VerdictTone;
}

const average = (values: readonly number[]) =>
  values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;

const known = (values: readonly (number | null | undefined)[]) =>
  values.filter((value): value is number => typeof value === 'number');

/**
 * About how long a person's voice took to reach the others: its round trip,
 * taken for both sides' halves, the jitter buffer and the codec; null without
 * both numbers. The server reads the real two sides, this minute only has one.
 */
export function delayOf(minute: Pick<VoiceMinute, 'jitterBufferMs' | 'rttMs'>): number | null {
  if (minute.rttMs === null || minute.jitterBufferMs === null) return null;
  return minute.rttMs + minute.jitterBufferMs + VOICE_CODEC_DELAY_MS;
}

export function verdictOf(minutes: readonly VoiceMinute[]): Verdict {
  const judged = minutes.filter((minute) => minute.level !== null);
  if (!judged.length) return { title: 'Нет данных о связи', text: 'Недостаточно наблюдений.', tone: 'neutral' };
  const flagged = judged.reduce((sum, minute) => sum + minute.polls.unstable + minute.polls.bad, 0);
  const total = judged.reduce((sum, minute) => sum + minute.polls.good + minute.polls.unstable + minute.polls.bad, 0);
  return {
    title: 'Наблюдения связи',
    text: `Отмечено наблюдений: ${flagged} из ${total}; охват неизвестен.`,
    tone: 'neutral'
  };
}

export interface Series {
  avg: number | null;
  peak: number | null;
}

export function seriesOf(values: readonly (number | null | undefined)[]): Series {
  const numbers = known(values);
  return { avg: average(numbers), peak: numbers.length ? Math.max(...numbers) : null };
}

export interface HeardSummary {
  /** Over all the speech: a minute with a minute of speech counts for more than one with three seconds. */
  concealedPct: number;
  /** The worst 15 seconds of any one speaker; the minute's own number where it was not kept. */
  worstConcealedPct: number;
  /** The most gaps in those 15 seconds; null where it was not kept. */
  worstGaps: number | null;
}

/**
 * A minute's worst of a side: its worst window, or its own number where that is
 * higher, as for speakers who never said enough in one window to judge it by.
 */
export const worstOf = (side: VoiceMinuteHeard | null | undefined) =>
  side ? Math.max(side.worstConcealedPct ?? 0, side.concealedPct) : null;

/** One side of a person's voice over their minutes; null with too little speech in any of them. */
export function heardSummary(sides: readonly (VoiceMinuteHeard | null | undefined)[]): HeardSummary | null {
  const heard = sides.filter((side): side is VoiceMinuteHeard => Boolean(side));
  if (heard.length === 0) return null;
  const weight = (side: VoiceMinuteHeard) => side.speechS ?? 1;
  const total = heard.reduce((sum, side) => sum + weight(side), 0);
  const gaps = known(heard.map((side) => side.worstGaps));
  return {
    concealedPct: heard.reduce((sum, side) => sum + side.concealedPct * weight(side), 0) / Math.max(1, total),
    worstConcealedPct: Math.max(...known(heard.map(worstOf))),
    worstGaps: gaps.length ? Math.max(...gaps) : null
  };
}
