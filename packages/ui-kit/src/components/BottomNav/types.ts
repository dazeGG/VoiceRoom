export interface BottomNavProps {
  /** Name of the navigation landmark. */
  label: string;
}

export interface BottomNavItemProps {
  label: string;
  current?: boolean;
  /** Unread count at the icon's corner; hidden at 0, shown as 99+ above 99. */
  badge?: number;
  /** What the count means, read instead of the bare number. */
  badgeLabel?: string;
}
