import { t } from '@/shared/i18n';
import { WHATS_NEW_RELEASE } from '@/shared/whats-new-release';
import { hasUnseenWhatsNew } from '@voiceroom/shared/account-security';
import type { WhatsNew } from '@voiceroom/shared/contracts/account';

/** What a slide's extra button opens: the hat section of the profile settings, or the themes. */
export type WhatsNewAction = 'hats' | 'themes';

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

function slideMedia(name: string): Pick<WhatsNewSlide, 'video' | 'poster'> {
  const path = `/whats-new/web-1.11.0/${name}`;
  return { video: `${path}.mp4`, poster: `${path}.webp` };
}

// The media paths identify the recorded clips and their first-frame posters.
export const WHATS_NEW_SLIDES: WhatsNewSlides | null = [
  {
    ...slideMedia('themes'),
    get alt() {
      return t('Настройки, «Внешний вид»: в новой теме меняют акцент, фон и скругление, приложение перекрашивается');
    },
    get title() {
      return t('Свои темы');
    },
    get text() {
      return t('Выберите акцент, фон и скругление, и VoiceRoom сразу перекрасится. Тем можно сделать сколько угодно.');
    },
    action: 'themes'
  },
  {
    ...slideMedia('share'),
    get alt() {
      return t('Чат: карточка темы от друга, окно «Применить тему?» с границей между старым и новым видом');
    },
    get title() {
      return t('Темы от друзей');
    },
    get text() {
      return t('Скопируйте код темы и отправьте в чат. Друг сравнит, как было и как станет, и включит её себе.');
    }
  },
  {
    ...slideMedia('css'),
    get alt() {
      return t('Настройки, «Внешний вид»: в поле «Свой CSS для всех тем» вставляют стиль, скругления пропадают');
    },
    get title() {
      return t('Свой CSS');
    },
    get text() {
      return t('Меняйте форму, шрифты и расположение частей. CSS можно добавить к одной теме или сразу ко всем.');
    }
  },
  {
    ...slideMedia('move'),
    get alt() {
      return t('Экран «Звонок открыт в другом месте»: кнопка «Продолжить здесь» возвращает в звонок');
    },
    get title() {
      return t('Звонок переходит за вами');
    },
    get text() {
      return t(
        'Зайдите в ту же комнату с другого устройства или вкладки, и звонок перейдёт туда. Вернуть его тоже легко.'
      );
    }
  }
];

// Leave enough playback time for every clip to finish at least one loop.
export const WHATS_NEW_SLIDE_MS = 8000;

export function shouldShowWhatsNew(state: WhatsNew): boolean {
  return hasUnseenWhatsNew(state.lastSeen, WHATS_NEW_RELEASE);
}
