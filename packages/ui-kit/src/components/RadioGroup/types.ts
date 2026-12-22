export interface RadioOption {
  value: string;
  label: string;
  description?: string | undefined;
  disabled?: boolean | undefined;
}

export interface RadioGroupProps {
  options?: readonly RadioOption[] | undefined;
  /**
   * `corner` is a row of small screen frames, each with a marker in one corner. The option values are
   * `top-left`, `top-right`, `bottom-left` and `bottom-right`; the label is the tooltip and the accessible name.
   */
  variant?: 'list' | 'card' | 'tile' | 'corner' | undefined;
  disabled?: boolean | undefined;
  name?: string | undefined;
  required?: boolean | undefined;
}

export interface RadioGroupItemProps {
  option: RadioOption;
  variant?: RadioGroupProps['variant'];
}
