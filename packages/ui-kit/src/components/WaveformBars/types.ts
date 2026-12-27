export interface WaveformBarsProps {
  /** Loudness of each bar, 0..100. */
  peaks: number[];
  /** Played share, 0..1. */
  progress: number;
  size?: 'sm' | 'md';
  /** The bars share the whole width of the container; where they do not fit, neighbours merge. */
  fill?: boolean;
  /**
   * A recording being made: the newest bar stays at the end, older ones leave at
   * the start, and nothing is marked as played.
   */
  live?: boolean;
}
