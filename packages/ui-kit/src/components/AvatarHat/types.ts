import type { HatId } from '@voiceroom/shared/contracts/hats';

/**
 * How a hat moves.
 * - `still`: no movement (calls, lists).
 * - `putOn`: drops and bounces once, then stays still.
 * - `loop`: the earned hats' own effect, running until the mode changes.
 */
export type AvatarHatMotion = 'still' | 'putOn' | 'loop';

export interface AvatarHatProps {
  hat: HatId;
  motion?: AvatarHatMotion | undefined;
}
