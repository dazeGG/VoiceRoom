export type Pattern = 'clean' | 'spread' | 'burst';
export interface Trial {
  id: string;
  pattern: Pattern;
  activity: 'continuous' | 'intermittent' | 'sparse';
  split: 'development' | 'holdout';
  packets: number;
  lost: number;
  gaps: number;
}

/** Synthetic packet schedules, not recorded speech or an emulation of netem. */
export function makeTrial(pattern: Pattern, activity: Trial['activity'], split: Trial['split']): Trial {
  const packets = { continuous: 300, intermittent: 150, sparse: 50 }[activity];
  const lost = pattern === 'clean' ? 0 : Math.floor(packets / 10);
  return {
    id: `${split}-${activity}-${pattern}`,
    pattern,
    activity,
    split,
    packets,
    lost,
    gaps: pattern === 'burst' ? 1 : lost
  };
}

export function matrix(): Trial[] {
  return (['development', 'holdout'] as const).flatMap((split) =>
    (['continuous', 'intermittent', 'sparse'] as const).flatMap((activity) =>
      (['clean', 'spread', 'burst'] as const).map((pattern) => makeTrial(pattern, activity, split))
    )
  );
}

export function shuffled<T>(items: readonly T[], random: () => number = Math.random): T[] {
  const result = [...items];
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    const a = result[i];
    const b = result[j];
    if (a !== undefined && b !== undefined) {
      result[i] = b;
      result[j] = a;
    }
  }
  return result;
}

export function summarize(
  rows: readonly { rating: string | null; intelligibility: string | null; interruptions: string | null }[]
) {
  return {
    trials: rows.length,
    rated: rows.filter((row) => row.rating !== null).length,
    intelligibilityRated: rows.filter((row) => row.intelligibility !== null).length,
    interruptionsRated: rows.filter((row) => row.interruptions !== null).length
  };
}

if (process.argv[1]?.replaceAll('\\', '/').endsWith('/trials.mts')) {
  console.log(JSON.stringify(shuffled(matrix()), null, 2));
}
