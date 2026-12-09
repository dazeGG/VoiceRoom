import { t } from '@/shared/i18n';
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

// The release's story: one slide on the New Year, with a still picture of the hats.
export const WHATS_NEW_SLIDES: readonly [WhatsNewSlide, ...WhatsNewSlide[]] = [
  {
    poster: '/whats-new/web-1.8.0/new-year.webp',
    get alt() {
      return t(
        'Пять новогодних шапок на аватарках: красная, вязаная, «Компания», рожки с гирляндой и «Новогодняя ночь»'
      );
    },
    get title() {
      return t('Новый год в VoiceRoom');
    },
    get text() {
      return t(
        'Шапки на аватарках, гирлянда со снегом и новогодние звуки. Всё до 14 января, а декор и звуки выключаются в «Внешнем виде».'
      );
    },
    action: 'hats'
  }
];

// Leave enough playback time for every clip to finish at least one loop.
export const WHATS_NEW_SLIDE_MS = 8000;

export function shouldShowWhatsNew(state: WhatsNew): boolean {
  return hasUnseenWhatsNew(state.lastSeen, WHATS_NEW_RELEASE);
}
