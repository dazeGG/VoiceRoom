import type { AvatarHatKind, AvatarHatMotion } from '../AvatarHat/types';

export interface ParticipantTileFaceProps {
  name: string;
  initials: string;
  avatarSrc?: string | null | undefined;
  /** The New Year hat on the avatar. An earned one plays its effect. */
  hat?: AvatarHatKind | null | undefined;
  /** `putOn` on a tile that has just appeared, so the hat lands once when someone joins. Omitted, an earned hat loops. */
  hatMotion?: AvatarHatMotion | undefined;
  /** Opens a card about the hat on hover: its name, how it is earned and an optional link. Leave it out on your own tile. */
  hatHint?: { label: string; rule: string; actionLabel?: string | undefined } | undefined;
  local?: boolean | undefined;
  statusLabel?: string | undefined;
  state?: 'connected' | 'reconnecting' | 'absent' | undefined;
}
