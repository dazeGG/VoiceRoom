export type BadgeCategory = 'slate' | 'indigo';

export interface BadgeProps {
  count?: number;
  /** Spoken label for a status or an exact count, including counts displayed as 99+. */
  label?: string;
  /** `xs` is for a dot only: 6 inside a line of small text. */
  size?: 'xs' | 'sm' | 'md';
  tone?: 'accent' | 'muted' | 'danger' | 'warning' | 'soft' | 'online' | BadgeCategory;
  variant?: 'pill' | 'dot' | 'label';
  ring?: boolean;
}
