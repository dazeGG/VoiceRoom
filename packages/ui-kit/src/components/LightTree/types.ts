export interface LightTreeProps {
  /** Rendered width in px; the height follows the 220 x 280 drawing. */
  size?: number | undefined;
  /** Snow drift under the tree. */
  drift?: boolean | undefined;
  /** Some lights pulse. Reduced motion always stills them. */
  twinkle?: boolean | undefined;
}
