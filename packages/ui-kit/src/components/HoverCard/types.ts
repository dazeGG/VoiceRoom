export interface HoverCardProps {
  ariaLabel?: string;
  side?: 'top' | 'right' | 'bottom' | 'left';
  align?: 'start' | 'center' | 'end';
  /** For a card hosted separately from its trigger. */
  anchor?: HTMLElement | { getBoundingClientRect: () => DOMRect } | undefined;
  /** Keep a card opened by an external action interactive and dismissible. */
  pinned?: boolean;
  /** A hint only: pressing the trigger does not pin the card (the trigger does something else, or nothing). */
  preview?: boolean;
}
