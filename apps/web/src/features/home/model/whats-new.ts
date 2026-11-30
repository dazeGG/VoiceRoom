import { t } from '@/shared/i18n';
import { WHATS_NEW_RELEASE } from '@/shared/whats-new-release';
import { hasUnseenWhatsNew } from '@voiceroom/shared/account-security';
import type { WhatsNew } from '@voiceroom/shared/contracts/account';

/** What a slide's extra button opens: the privacy settings or the chat with the developer. */
export type WhatsNewAction = 'privacy' | 'support';

export interface WhatsNewSlide {
  video: string;
  poster: string;
  alt: string;
  title: string;
  text: string;
  action?: WhatsNewAction;
}

function slideMedia(name: string): Pick<WhatsNewSlide, 'video' | 'poster'> {
  const path = `/whats-new/web-1.6.0/${name}`;
  return { video: `${path}.mp4`, poster: `${path}.webp` };
}

// The media paths identify the recorded clips and their first-frame posters.
export const WHATS_NEW_SLIDES: readonly [WhatsNewSlide, WhatsNewSlide, ...WhatsNewSlide[]] = [
  {
    ...slideMedia('chats'),
    get alt() {
      return t('Боковая панель с чатами, страница «Друзья» с вкладками и окно «Новый чат» с поиском людей');
    },
    get title() {
      return t('Чаты и друзья');
    },
    get text() {
      return t('Слева теперь ваши переписки. Друзья и заявки живут на своей странице, а «Новый чат» найдёт любого.');
    }
  },
  {
    ...slideMedia('files'),
    get alt() {
      return t('Чат: в сообщение добавляют документ и фото, они уходят собеседнику');
    },
    get title() {
      return t('Файлы в чате');
    },
    get text() {
      return t('Отправляйте любые файлы до 25 МБ в личные сообщения и чат комнаты. Фото с телефона и GIF тоже.');
    }
  },
  {
    ...slideMedia('privacy'),
    get alt() {
      return t('Настройки, «Конфиденциальность»: кто может писать и звонить, чёрный список');
    },
    get title() {
      return t('Кто может вам писать');
    },
    get text() {
      return t(
        'Теперь написать вам может не только друг. В «Конфиденциальности» выберите, кто может писать и звонить.'
      );
    },
    action: 'privacy'
  },
  {
    ...slideMedia('server'),
    get alt() {
      return t('Комната: открывают выбор сервера рядом с «Пригласить» и переключают звонок на Москву');
    },
    get title() {
      return t('Петербург или Москва');
    },
    get text() {
      return t('Выберите сервер звонка рядом с «Пригласить». Вся комната переедет вместе с вами, не выходя из звонка.');
    }
  },
  {
    ...slideMedia('support'),
    get alt() {
      return t('Карточка «Как вам VoiceRoom?» открывает чат с разработчиком, в меню «+» есть «Приложить диагностику»');
    },
    get title() {
      return t('Напишите разработчику');
    },
    get text() {
      return t('Расскажите, что нравится и что мешает. Я отвечаю в этом же чате, а диагностику можно приложить сразу.');
    },
    action: 'support'
  }
];

// Leave enough playback time for every clip to finish at least one loop.
export const WHATS_NEW_SLIDE_MS = 8000;

export function shouldShowWhatsNew(state: WhatsNew): boolean {
  return hasUnseenWhatsNew(state.lastSeen, WHATS_NEW_RELEASE);
}
