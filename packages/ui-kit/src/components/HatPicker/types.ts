import type { HatId } from '@voiceroom/shared/contracts/hats';

export interface HatPickerOption {
  /** A hat id, or `none` for «Без шапки». */
  value: HatId | 'none';
  label: string;
  /** How to earn a locked hat, or a short note on an earned one. */
  hint?: string | undefined;
  /** Not earned yet: the card cannot be chosen and shows its hint and progress. */
  locked?: boolean | undefined;
  /** Progress towards a locked hat, 0 to 100. */
  progress?: number | null | undefined;
  /** An earned hat plays its own effect on the preview. */
  loops?: boolean | undefined;
}

export interface HatPickerProps {
  options: readonly HatPickerOption[];
  /** The person the preview shows. */
  name: string;
  colorKey?: string | null | undefined;
  src?: string | null | undefined;
  /** Accessible name of the heart toggle on a card, e.g. «Любимая». */
  heartLabel?: string | undefined;
  /** Small avatar-only cells in one row, for a popover: no heart, hint or progress. The name stays the accessible label. An earned hat still plays its effect. */
  compact?: boolean | undefined;
  /** Blocks every choice while a change is being saved. */
  disabled?: boolean | undefined;
}
