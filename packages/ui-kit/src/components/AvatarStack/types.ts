import type { HatId } from '@voiceroom/shared/contracts/hats';

export interface AvatarStackItem {
  id: string;
  label: string;
  initials: string;
  background: string;
  foreground?: string;
  shadow?: string;
  src?: string | null;
  hat?: HatId | null;
}

export interface AvatarStackProps {
  items: AvatarStackItem[];
  maxAvatars?: number | null;
  size?: number;
  ariaLabel?: string;
}
