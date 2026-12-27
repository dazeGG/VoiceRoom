export interface SettingsGroupProps {
  heading?: string | undefined;
  description?: string | undefined;
  /**
   * `card`: the rows on one rounded surface, for phone screens; the heading is a small label above it
   * and the description a note under it.
   */
  variant?: 'plain' | 'card';
}
