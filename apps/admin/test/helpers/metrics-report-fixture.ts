// A metrics report of made-up days for the audience and quality pages.

import type {
  MetricsCoverage,
  MetricsGroups,
  MetricsQualityDay,
  MetricsReport,
  MetricsRetention,
  QualityTotals
} from '@voiceroom/shared/contracts/metrics';

export const start = '2026-12-07T00:00:00+03:00';
export const end = '2026-12-14T00:00:00+03:00';
export const coverage: MetricsCoverage = {
  from: start,
  through: end,
  observedFrom: start,
  observedThrough: end,
  partial: false,
  provisional: false
};
export const missing: MetricsCoverage = { ...coverage, observedFrom: null, observedThrough: null };

const action = (people: number) => ({ people, accounts: Math.floor(people / 2) });
const bucket = (date: string) => ({ date, asOf: end, frozen: false });
const windowOf = (people: number) => ({
  people,
  accounts: Math.floor(people / 2),
  coverage,
  actions: {
    voice: action(people),
    message: action(Math.floor(people / 2)),
    reaction: action(Math.floor(people / 4)),
    call_placed: action(1),
    call_answered: action(1),
    room_created: action(2)
  }
});
const totals = (rooms: number, people: number, hours: number) => ({
  rooms,
  people,
  overlapSeconds: hours * 3600
});

export const week = (date: string, overrides: Partial<MetricsGroups> = {}): MetricsGroups => ({
  ...bucket(date),
  ...totals(4, 12, 20),
  roomKinds: {
    static_main: totals(3, 9, 15),
    temporary_main: totals(1, 3, 5),
    widget: totals(0, 0, 0),
    unknown: totals(0, 0, 0)
  },
  unknownPersonStays: 0,
  unknownPersonSeconds: 0,
  coverage,
  ...overrides
});

export const cohort = (date: string, size: number, overrides: Partial<MetricsRetention> = {}): MetricsRetention => ({
  ...bucket(date),
  cohortSize: size,
  coverage,
  windows: {
    w1: { retained: Math.round(size / 2), rate: size >= 5 ? 0.5 : null, coverage },
    w2: { retained: null, rate: null, coverage },
    w4: { retained: null, rate: null, coverage: missing }
  },
  ...overrides
});

export const quality = (overrides: Partial<QualityTotals> = {}): QualityTotals => {
  const spread = { count: 10, median: 30, p90: 60, worst: 90 };
  return {
    stays: 4,
    voiceMinutes: 120,
    sampledMinutes: 100,
    signals: {
      uplinkLossPct: { ...spread, median: 0.5 },
      jitterBufferMs: spread,
      rttMs: spread,
      concealedPct: { ...spread, median: 1 },
      gapsPerMin: { ...spread, median: 0.2 }
    },
    polls: { count: 10, good: 9, unstable: 1, bad: 0, median: 'good', p90: 'unstable', worst: 'unstable' },
    ...overrides
  };
};

export const qualityDay = (date: string, overrides: Partial<MetricsQualityDay> = {}): MetricsQualityDay => ({
  ...bucket(date),
  timezone: 'Europe/Moscow',
  definitionVersion: 1,
  coverage,
  totals: quality(),
  breakdowns: [],
  ...overrides
});

/** A report of the given days (oldest first); every day carries activity and quality. */
export function reportOf(days: readonly string[], overrides: Partial<MetricsReport> = {}): MetricsReport {
  return {
    ok: true,
    from: days[0] ?? '2026-12-07',
    to: days.at(-1) ?? '2026-12-07',
    timezone: 'Europe/Moscow',
    definitionVersion: 1,
    groups: [week('2026-12-07')],
    previousComparable: null,
    activity: days.map((date, index) => ({
      ...bucket(date),
      windows: { dau: windowOf(10 + index), wau: windowOf(40 + index), mau: windowOf(90 + index) }
    })),
    connected: days.map((date) => ({ ...bucket(date), wau: 30, mau: 60, coverage: { wau: coverage, mau: coverage } })),
    retention: [cohort('2026-12-07', 10)],
    conversion: [],
    quality: days.map((date) => qualityDay(date)),
    ...overrides
  };
}
