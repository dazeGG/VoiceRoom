import { WHATS_NEW_RELEASE } from '@/shared/whats-new-release';
import { hasUnseenWhatsNew } from '@voiceroom/shared/account-security';
import type { WhatsNew } from '@voiceroom/shared/contracts/account';

/** What a slide's extra button opens: the hat section of the profile settings. */
export type WhatsNewAction = 'hats';

export interface WhatsNewSlide {
  /** A looping clip; a slide without one shows its poster as a still picture. */
  video?: string;
  poster: string;
  alt: string;
  title: string;
  text: string;
  action?: WhatsNewAction;
}

export type WhatsNewSlides = readonly [WhatsNewSlide, ...WhatsNewSlide[]];

export const WHATS_NEW_SLIDES: WhatsNewSlides | null = null;

// Leave enough playback time for every clip to finish at least one loop.
export const WHATS_NEW_SLIDE_MS = 8000;

export function shouldShowWhatsNew(state: WhatsNew): boolean {
  return hasUnseenWhatsNew(state.lastSeen, WHATS_NEW_RELEASE);
}
