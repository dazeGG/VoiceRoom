import type { HatId } from '@voiceroom/shared/contracts/hats';

/**
 * How a hat moves.
 * - `still`: no movement (calls, lists).
 * - `putOn`: drops and bounces once, then stays still.
 * - `loop`: the earned hats' own effect, running until the mode changes.
 */
export type AvatarHatMotion = 'still' | 'putOn' | 'loop';

/** A hat, or the dashed `ghost` (the faded red hat) that invites a guest to try one on. */
export type AvatarHatKind = HatId | 'ghost';

export interface AvatarHatProps {
  hat: AvatarHatKind;
  motion?: AvatarHatMotion | undefined;
}
