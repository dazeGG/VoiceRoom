import type { HatId } from '@voiceroom/shared/contracts/hats';
import type { Relationship } from '@voiceroom/shared/contracts/social';
import type { PresenceStatus } from '@/shared/presence';

/**
 * Everything the card needs to render a person. `userId` is null for room
 * guests, who have no account and therefore no social actions.
 */
export interface ProfileCardPerson {
  userId: string | null;
  name: string;
  login: string;
  avatarUrl: string | null;
  avatarColorKey: string;
  avatarAccent: string | null;
  createdAt?: number | null;
  /** The hat worn in the season; the card shows it only then. */
  hat?: HatId | null | undefined;
  /** The hat with the heart: all the card shows once the season is over. */
  heartHat?: HatId | null | undefined;
  presence: PresenceStatus;
}

/** The friends API relationship plus oneself and the guest case. */
export type ProfileCardRelationship = Relationship | 'self' | 'unavailable';

export interface ProfileCardProps {
  person: ProfileCardPerson;
  relationship: ProfileCardRelationship;
  /** Epoch millis the friendship started; only shown when relationship is 'friend'. */
  friendsSince?: number | null;
  busy?: boolean;
  /** `lg` is the settings header: a bigger avatar and name. */
  size?: 'md' | 'lg';
  /** Given, the avatar is a button with this name that calls `onAvatarClick`. */
  avatarLabel?: string;
  onAvatarClick?: () => void;
  onMessage?: () => void;
  onAddFriend?: () => void;
  onAcceptRequest?: () => void;
  onRemoveFriend?: () => void;
}
