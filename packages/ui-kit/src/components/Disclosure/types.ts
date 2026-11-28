export interface DisclosureProps {
  /** The heading of the hidden part, shown on the toggle. */
  title: string;
  /** How many items are inside, shown after the title. */
  count?: number | undefined;
  /** Open on first render. Closed by default, so what follows the disclosure stays in view. */
  defaultOpen?: boolean;
}
