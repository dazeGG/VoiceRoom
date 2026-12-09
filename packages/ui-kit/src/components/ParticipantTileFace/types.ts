import type { HatId } from '@voiceroom/shared/contracts/hats';

import type { AvatarHatMotion } from '../AvatarHat/types';

export interface ParticipantTileFaceProps {
  name: string;
  initials: string;
  avatarSrc?: string | null | undefined;
  /** The New Year hat on the avatar. It stays still in a call. */
  hat?: HatId | null | undefined;
  /** `putOn` on a tile that has just appeared, so the hat lands once when someone joins. */
  hatMotion?: AvatarHatMotion | undefined;
  /** Opens a card about the hat on hover: its name, how it is earned and an optional link. Leave it out on your own tile. */
  hatHint?: { label: string; rule: string; actionLabel?: string | undefined } | undefined;
  local?: boolean | undefined;
  statusLabel?: string | undefined;
  state?: 'connected' | 'reconnecting' | 'absent' | undefined;
}
