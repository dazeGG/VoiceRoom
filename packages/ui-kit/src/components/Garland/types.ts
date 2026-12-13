export interface GarlandProps {
  /** Picks bulb colours, glow and orientation. Equal-width swags always end at the edges of the container. */
  seed?: number | undefined;
  /** Bulbs pulse softly. Off by default: a garland in a call stays still. Reduced motion always stills it. */
  twinkle?: boolean | undefined;
}
