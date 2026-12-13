import type { AvatarHatKind } from '../AvatarHat/types';

export interface HatHintProps {
  /** The hat; with none (or `disabled`) the slot is drawn bare, so one markup serves avatars with and without a hint. */
  hat?: AvatarHatKind | null | undefined;
  disabled?: boolean | undefined;
  /** The hat's name, e.g. «Рожки с гирляндой». */
  label?: string | undefined;
  /** How the hat is earned, e.g. «За 10 часов в голосе». */
  rule?: string | undefined;
  /** The link under the text; no link when empty, e.g. «Выбрать свою шапку». */
  actionLabel?: string | undefined;
  /** Keeps the hat still even when it is an earned one (calls stay still). */
  still?: boolean | undefined;
  /** Makes the avatar a keyboard stop that opens the hint on focus. */
  focusable?: boolean | undefined;
  side?: 'top' | 'right' | 'bottom' | 'left' | undefined;
}
