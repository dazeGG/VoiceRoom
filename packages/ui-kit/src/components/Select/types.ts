import type { PopoverPlacement } from '../Popover/types';

export type SelectOption = {
  value: string;
  label: string;
  lang?: string;
  disabled?: boolean | undefined;
  description?: string | undefined;
};

export type SelectSize = 'sm' | 'md' | 'lg';
export type SelectVariant = 'default' | 'ghost';

/** The chosen value is the component's `v-model`; `valueChange` fires only when the user picks a different option. */
export type SelectProps = {
  native?: boolean;
  iconOnly?: boolean | undefined;
  name?: string | undefined;
  options?: readonly SelectOption[] | undefined;
  label?: string | undefined;
  panelLabel?: string | undefined;
  disabled?: boolean | undefined;
  placement?: PopoverPlacement | undefined;
  portalTarget?: HTMLElement | undefined;
  flip?: boolean | undefined;
  size?: SelectSize | undefined;
  variant?: SelectVariant | undefined;
};
