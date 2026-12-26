export interface ButtonProps {
  variant?:
    | 'primary'
    | 'ghost'
    | 'outline'
    | 'dashed'
    | 'plain'
    | 'soft'
    | 'highlight'
    | 'gradient'
    | 'danger'
    | 'danger-ghost'
    | undefined;
  /** Control heights: xs 28, sm 32, md 40, lg 44, xl 48. */
  size?: 'xs' | 'sm' | 'md' | 'lg' | 'xl' | 'inline' | undefined;
  type?: 'button' | 'submit' | undefined;
  href?: string;
  to?: string;
  disabled?: boolean | undefined;
  scrim?: boolean;
  pill?: boolean;
  /** `tile`: the icon above the label, as tall as the grid cell it sits in. */
  layout?: 'center' | 'start' | 'spaced' | 'tile';
  wrap?: boolean;
  fill?: boolean;
  busy?: boolean | undefined;
  /** A supporting note. The gradient variant puts it beneath the label. */
  hint?: string | undefined;
}
