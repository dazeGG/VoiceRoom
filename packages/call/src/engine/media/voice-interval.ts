import { createLogger } from '../diagnostics';

const log = createLogger('room:stats');

export function monotonicDelta(now: number | undefined, before: number | undefined): number | undefined {
  return now !== undefined && before !== undefined && before >= 0 && now >= before ? now - before : undefined;
}

/** RTP loss estimates can be signed and can decrease when packets arrive late. */
export function packetLossDelta(now: number | undefined, before: number | undefined): number {
  if (now === undefined || before === undefined) return 0;
  return Math.max(0, Math.max(0, now) - Math.max(0, before));
}

interface RecoveryCounters {
  concealedSamples?: number | undefined;
  silentConcealedSamples?: number | undefined;
  concealmentEvents?: number | undefined;
}

export function recoveryDelta(
  now: RecoveryCounters,
  before: RecoveryCounters,
  playedSamples: number | undefined,
  engine: 'browser' | 'native'
): { concealedSamples: number; gaps: number } | undefined {
  const concealed = monotonicDelta(now.concealedSamples, before.concealedSamples);
  const silent = monotonicDelta(now.silentConcealedSamples, before.silentConcealedSamples);
  const gaps = monotonicDelta(now.concealmentEvents, before.concealmentEvents);
  if (concealed === undefined && now.concealedSamples === undefined && before.concealedSamples === undefined) return;

  let reason: string;
  if (concealed === undefined) {
    reason = 'concealment-counter-discontinuity';
  } else if (silent === undefined && concealed > 0) {
    reason = 'silent-concealment-unknown';
  } else if ((silent ?? 0) > concealed) {
    reason = 'silent-concealment-exceeds-total';
  } else if (playedSamples !== undefined && concealed > playedSamples) {
    reason = 'concealment-exceeds-total-samples';
  } else {
    return { concealedSamples: concealed - (silent ?? 0), gaps: gaps ?? 0 };
  }
  log.debug('voice recovery interval omitted', {
    engine,
    reason,
    playedSamples: playedSamples ?? null,
    concealed: concealed ?? null,
    silent: silent ?? null,
    gaps: gaps ?? null,
    previousConcealed: before.concealedSamples ?? null,
    currentConcealed: now.concealedSamples ?? null,
    previousSilent: before.silentConcealedSamples ?? null,
    currentSilent: now.silentConcealedSamples ?? null
  });
}
