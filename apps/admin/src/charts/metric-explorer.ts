// What the metric explorer says about a metric: one figure for a period, and how it moved against the one before.

export type MetricMode = 'sum' | 'average' | 'last';
export type ChangeUnit = 'percent' | 'points';

export interface ExplorerMetric {
  id: string;
  label: string;
  /** One value per point of the period; null is not measured. */
  current: readonly (number | null)[];
  /** The same for the period before; absent when there is none to compare with. */
  previous?: readonly (number | null)[] | undefined;
  /** How the points make one figure: their sum, their mean, or the last known. */
  mode: MetricMode;
  format: (value: number) => string;
  /** A metric that is itself a share changes in points of it, not in percent of it. */
  changeUnit?: ChangeUnit | undefined;
  /** The axis starts here (zero by default) and ends at `top` (rounded up from the data by default). */
  floor?: number | undefined;
  top?: number | undefined;
  /** What the metric counts, in a sentence. */
  what: string;
}

const known = (values: readonly (number | null)[] | undefined): number[] =>
  (values ?? []).filter((value): value is number => value !== null && Number.isFinite(value));

/** The figure of a period, or null when nothing in it was measured. */
export function aggregate(values: readonly (number | null)[] | undefined, mode: MetricMode): number | null {
  const present = known(values);
  if (present.length === 0) return null;
  if (mode === 'last') return present.at(-1) ?? null;
  const sum = present.reduce((total, value) => total + value, 0);
  return mode === 'sum' ? sum : sum / present.length;
}

const oneDecimal = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 1 });
const MINUS = '−';

const signed = (value: number, text: string) => (value > 0 ? `+${text}` : value < 0 ? `${MINUS}${text}` : text);

/**
 * «+12%», «+1,5 п.п.» or «без изменений» when it is zero; null when there is nothing honest to say: no previous period, or a
 * percent of a previous figure of zero.
 */
export const NO_CHANGE = 'без изменений';

export function changeText(
  current: number | null,
  previous: number | null,
  unit: ChangeUnit = 'percent'
): string | null {
  if (current === null || previous === null) return null;
  if (unit === 'points') {
    const delta = Math.round((current - previous) * 10) / 10;
    if (delta === 0) return NO_CHANGE;
    return `${signed(delta, oneDecimal.format(Math.abs(delta)))} п.п.`;
  }
  if (previous === 0) return null;
  const percent = ((current - previous) / Math.abs(previous)) * 100;
  const shown = Math.abs(percent) < 10 ? Math.round(percent * 10) / 10 : Math.round(percent);
  if (shown === 0) return NO_CHANGE;
  return `${signed(shown, oneDecimal.format(Math.abs(shown)))}%`;
}

/** Whether a metric has anything measured in it. */
export const hasData = (metric: ExplorerMetric): boolean => known(metric.current).length > 0;
