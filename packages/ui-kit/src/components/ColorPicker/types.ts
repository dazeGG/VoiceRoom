import type { ColorRange } from '../../theme-colors';

export interface ColorPreset {
  label: string;
  value: string;
}

export interface ColorPickerProps {
  /** Accessible name of the swatch and of the panel; the visible label belongs to the row around it. */
  label: string;
  /** Colours outside the range cannot be picked. */
  range?: ColorRange | undefined;
  presets?: readonly ColorPreset[] | undefined;
  disabled?: boolean | undefined;
}
