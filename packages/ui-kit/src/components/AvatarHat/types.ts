import type { HatId } from '@voiceroom/shared/contracts/hats';

/**
 * How a hat moves.
 * - `still`: no movement (calls, lists).
 * - `putOn`: drops and bounces once, then stays still.
 * - `loop`: the earned hats' own effect, running until the mode changes.
 */
export type AvatarHatMotion = 'still' | 'putOn' | 'loop';

/**
 * A hat, or a ghost that invites a guest to get one: `ghost` is the faded red hat,
 * `ghost-midnight` the faded «Новогодняя ночь».
 */
export type AvatarHatKind = HatId | 'ghost' | 'ghost-midnight';

export interface AvatarHatProps {
  hat: AvatarHatKind;
  motion?: AvatarHatMotion | undefined;
}
