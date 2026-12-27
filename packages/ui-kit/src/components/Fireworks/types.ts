export interface FireworksProps {
  /**
   * Seconds since midnight right now, negative before it. Read with every frame, so the
   * salute keeps to the clock of the greeting and a late viewer joins in the middle.
   */
  elapsed: () => number;
}
