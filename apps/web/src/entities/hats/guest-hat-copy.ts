import type { HatId } from '@voiceroom/shared/contracts/hats';
import { PARTY_MIN_PEOPLE } from '@voiceroom/shared/contracts/hats';
import { t } from '@/shared/i18n';
import type { GuestNight } from './guest-night';
import { hatName } from './hat-hint';

/** Whether a guest's registration would earn «Компания» at once: the call already holds enough people. */
export function partyAtOnce(peopleInCall: number): boolean {
  return peopleInCall >= PARTY_MIN_PEOPLE;
}

/**
 * What a hat is for a guest: free hats go on after registering, earned ones fall back to «Красная»
 * (server rule). In the night the guest is already in voice, so «Новогодняя ночь» is theirs with an account.
 */
export function guestHatHow(hat: HatId, peopleInCall: number, night: GuestNight = null): string {
  if (hat === 'midnight' && night === 'night') return t('Вы уже в голосе: с аккаунтом она сразу ваша.');
  if (hat === 'santa' || hat === 'knit') return t('Доступна всем: наденется сразу после регистрации.');
  if (hat === 'party') {
    return partyAtOnce(peopleInCall)
      ? t('За звонок втроём, и вы уже в таком. С аккаунтом она сразу ваша.')
      : t('За звонок втроём. Пока наденется Красная.');
  }
  if (hat === 'antlers') return t('За 10 часов в голосе. Пока наденется Красная.');
  return t('Зайти в голос 1 января до 8:00. Пока наденется Красная.');
}

/** The line that replaces the kicker of the registration dialog. */
export function guestHatDialogLine(hat: HatId, peopleInCall: number, night: GuestNight = null): string {
  if (hat === 'midnight' && night === 'night') {
    return t('Шапка «Новогодняя ночь» наденется, когда вы вернётесь в звонок.');
  }
  if (hat === 'santa' || hat === 'knit') {
    return hat === 'santa'
      ? t('Красная шапка наденется, когда вы вернётесь в звонок.')
      : t('Вязаная шапка наденется, когда вы вернётесь в звонок.');
  }
  if (hat === 'party') {
    return partyAtOnce(peopleInCall)
      ? t('Вы в звонке втроём — «Компания» наденется, когда вы вернётесь.')
      : t('Пока наденется Красная. «Компания» — за звонок втроём.');
  }
  if (hat === 'antlers') return t('Пока наденется Красная. Рожки — за 10 часов в голосе.');
  return t('Пока наденется Красная. «{p0}» — за голос 1 января до 8:00.', { p0: hatName('midnight') });
}

/** The hat the guest will actually wear after registering, for the picture in the dialog. */
export function guestHatAfterRegistration(hat: HatId, peopleInCall: number, night: GuestNight = null): HatId {
  if (hat === 'santa' || hat === 'knit' || (hat === 'midnight' && night === 'night')) return hat;
  return hat === 'party' && partyAtOnce(peopleInCall) ? 'party' : 'santa';
}
