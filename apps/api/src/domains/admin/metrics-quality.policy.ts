import { QUALITY_SIGNALS, QUALITY_VERDICTS, type QualityTotals } from '@voiceroom/shared/contracts/metrics';

type SignalValues = Record<(typeof QUALITY_SIGNALS)[number], number | null>;
type Polls = Pick<QualityTotals['polls'], (typeof QUALITY_VERDICTS)[number]>;

export function qualityAccumulator() {
  const values: Record<keyof SignalValues, number[]> = {
    uplinkLossPct: [],
    jitterBufferMs: [],
    rttMs: [],
    concealedPct: [],
    gapsPerMin: []
  };
  const polls: Polls = { good: 0, unstable: 0, bad: 0 };
  let stays = 0;
  let voiceMs = 0;
  let sampledMinutes = 0;

  function addStay(ms: number) {
    stays += 1;
    voiceMs += ms;
  }

  function addSample(sample: SignalValues, verdicts: Polls) {
    sampledMinutes += 1;
    for (const signal of QUALITY_SIGNALS) {
      const value = sample[signal];
      if (value !== null && Number.isFinite(value) && value >= 0) values[signal].push(value);
    }
    for (const verdict of QUALITY_VERDICTS) polls[verdict] += verdicts[verdict];
  }

  function totals(): QualityTotals {
    const count = polls.good + polls.unstable + polls.bad;
    const verdictAt = (fraction: number) => {
      if (count === 0) return null;
      const rank = Math.ceil(fraction * count);
      if (rank <= polls.good) return 'good';
      return rank <= polls.good + polls.unstable ? 'unstable' : 'bad';
    };
    return {
      stays,
      voiceMinutes: voiceMs / 60_000,
      sampledMinutes,
      signals: {
        uplinkLossPct: distribution(values.uplinkLossPct),
        jitterBufferMs: distribution(values.jitterBufferMs),
        rttMs: distribution(values.rttMs),
        concealedPct: distribution(values.concealedPct),
        gapsPerMin: distribution(values.gapsPerMin)
      },
      polls: { ...polls, count, median: verdictAt(0.5), p90: verdictAt(0.9), worst: verdictAt(1) }
    };
  }
  return { addStay, addSample, totals };
}

function distribution(values: number[]) {
  values.sort((left, right) => left - right);
  const count = values.length;
  const quantile = (fraction: number) => {
    const index = (count - 1) * fraction;
    const lower = values[Math.floor(index)];
    const upper = values[Math.ceil(index)];
    return lower === undefined || upper === undefined ? null : lower + (upper - lower) * (index % 1);
  };
  return { count, median: quantile(0.5), p90: quantile(0.9), worst: values.at(-1) ?? null };
}
