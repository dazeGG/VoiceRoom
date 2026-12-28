export interface ProgressProps {
  label: string;
  hideLabel?: boolean;
  hidePercent?: boolean;
  value?: number | null;
  size?: 'sm' | 'lg';
  /**
   * `track`: a decorative thin line. `meter`: a decorative bar of the given size that follows its value
   * without easing, for a comparison whose numbers are written next to it.
   */
  variant?: 'standard' | 'track' | 'meter';
  /** `neutral` paints a quiet fill for a level that is not the point of the screen; the default is the accent. */
  /** `strong` is the text colour: the «before» side of a comparison. */
  tone?: 'accent' | 'neutral' | 'strong' | 'beta';
  error?: boolean;
  /** A level that is high but not yet a failure: the bar is `--vr-warning`. `error` wins when both are set. */
  warning?: boolean;
}
