export interface ProgressProps {
  label: string;
  hideLabel?: boolean;
  hidePercent?: boolean;
  value?: number | null;
  size?: 'sm' | 'lg';
  /** A decorative thin track without a label or percentage. */
  variant?: 'standard' | 'track';
  /** `neutral` paints a quiet fill for a level that is not the point of the screen; the default is the accent. */
  tone?: 'accent' | 'neutral';
  error?: boolean;
  /** A level that is high but not yet a failure: the bar is `--vr-warning`. `error` wins when both are set. */
  warning?: boolean;
}
