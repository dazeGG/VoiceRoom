export interface FieldProps {
  id?: string | undefined;
  label: string;
  visuallyHiddenLabel?: boolean;
  visuallyHiddenHint?: boolean;
  /** Says beside the label that the field may be skipped; a string gives other words for it. */
  optional?: boolean | string | undefined;
  hint?: string | undefined;
  error?: string | undefined;
}

export interface FieldControlAttrs {
  id?: string | undefined;
  'aria-describedby'?: string | undefined;
  'aria-invalid'?: true | undefined;
}
