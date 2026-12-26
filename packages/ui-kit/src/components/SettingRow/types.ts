export interface SettingRowProps {
  label?: string | undefined;
  description?: string | undefined;
  stacked?: boolean;
  /** The current value, at the end of the row; in a stacked row, at the end of the title line. */
  value?: string | undefined;
  /** The whole row is a button that emits `activate`. It holds no control of its own. */
  interactive?: boolean;
  disabled?: boolean;
  /** Interactive rows: the arrow saying that something opens. */
  chevron?: boolean;
  tone?: 'default' | 'danger';
  /** A row that is only an action: its label in the middle, without an arrow. */
  centered?: boolean;
}
