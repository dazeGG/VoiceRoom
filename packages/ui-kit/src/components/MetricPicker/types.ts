export interface MetricPickerOption<T extends string = string> {
  id: T;
  label: string;
  /** The current figure, already formatted: «1 240». */
  valueText: string;
  /** The change against the previous period, already formatted: «+22%». Omit when there is nothing to compare. */
  changeText?: string | undefined;
  /** One value per point of the period; null is a gap. Drawn as a decorative line. */
  spark: readonly (number | null)[];
  disabled?: boolean;
}

export interface MetricPickerProps<T extends string> {
  options: readonly MetricPickerOption<T>[];
  /** The accessible name of the group. */
  label: string;
}
