// The app's update action, handed down so a theme card can offer it for a code
// made by a newer version. Without a provider the card has no button.

import type { InjectionKey } from 'vue';

export interface ThemeUpdate {
  /** An update is waiting and may be applied now. */
  available(): boolean;
  apply(): void;
}

export const THEME_UPDATE_KEY: InjectionKey<ThemeUpdate> = Symbol('theme-update');
