export interface GarlandProps {
  /** Picks the uneven spacing, sag and colours; the same seed always draws the same garland. */
  seed?: number | undefined;
  /** Bulbs pulse softly. Off by default: a garland in a call stays still. Reduced motion always stills it. */
  twinkle?: boolean | undefined;
}
