export interface WaveformBarsProps {
  /** Loudness of each bar, 0..100. */
  peaks: number[];
  /** Played share, 0..1. */
  progress: number;
  size?: 'sm' | 'md';
}
