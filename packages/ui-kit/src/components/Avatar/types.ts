import type { HatId } from '@voiceroom/shared/contracts/hats';

import type { AvatarHatMotion } from '../AvatarHat/types';

export interface AvatarProps {
  name: string;
  src?: string | null | undefined;
  colorKey?: string | null | undefined;
  size?: number | undefined;
  shape?: 'circle' | 'squircle' | undefined;
  background?: string | null | undefined;
  /** Letter colour to go with a custom `background`; the palette's otherwise. */
  foreground?: string | null | undefined;
  online?: boolean | null | undefined;
  showDot?: boolean | undefined;
  dnd?: boolean | undefined;
  afk?: boolean | undefined;
  ring?: string | undefined;
  /** Shows the current speaker. */
  speaking?: boolean | undefined;
  /** Decorative call halo. Adjacent text carries the call state. */
  ringing?: 'ringing' | 'silenced' | undefined;
  /** The VoiceRoom mark in brand volt in place of a picture, for the official account. */
  brand?: boolean | undefined;
  /** A New Year hat on the head; it rises above the avatar and is never clipped. */
  hat?: HatId | null | undefined;
  /** How the hat moves; `still` unless the surface is a profile card, the picker or a join. */
  hatMotion?: AvatarHatMotion | undefined;
}
