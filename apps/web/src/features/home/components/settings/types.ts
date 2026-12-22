export type SettingsTab =
  'profile' | 'sound' | 'hotkeys' | 'notifications' | 'app' | 'security' | 'privacy' | 'appearance';

/** The person the overlay preview shows as the user. */
export interface OverlayPreviewPerson {
  name: string;
  avatarUrl: string | null;
  avatarColorKey: string;
}
