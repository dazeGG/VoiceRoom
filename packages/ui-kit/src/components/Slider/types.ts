export type SliderProps = {
  min?: number;
  max?: number;
  step?: number;
  orientation?: 'horizontal' | 'vertical';
  /** `lg`: for fingers, a thumb of 24 in a hit zone of 44. */
  size?: 'md' | 'lg';
  defaultValue?: number;
  snap?: boolean;
  snapThreshold?: number;
  disabled?: boolean;
  /** Hide the default value-proportion fill; use when the `background` slot draws its own (e.g. a live level meter). */
  showFill?: boolean;
  /** `bare`: no track or thumb of its own; the `background` slot draws the value (e.g. a waveform that seeks). */
  variant?: 'track' | 'bare';
  ariaLabel?: string;
  ariaValueText?: string;
};
