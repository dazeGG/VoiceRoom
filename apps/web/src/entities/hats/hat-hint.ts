import type { HatId } from '@voiceroom/shared/contracts/hats';
import { useSessionStore } from '@/features/auth/session.store';
import { t } from '@/shared/i18n';
import { useGuestTryOnStore } from './guest-try-on.store';
import { useHatSectionStore } from './hat-section.store';

export interface HatHintCopy {
  label: string;
  rule: string;
  actionLabel?: string | undefined;
}

const NAMES: Record<HatId, () => string> = {
  santa: () => t('Красная'),
  knit: () => t('Вязаная'),
  party: () => t('Компания'),
  antlers: () => t('Рожки с гирляндой'),
  midnight: () => t('Новогодняя ночь')
};

const RULES: Record<HatId, () => string> = {
  santa: () => t('Бесплатная'),
  knit: () => t('Бесплатная'),
  party: () => t('За звонок втроём'),
  antlers: () => t('За 10 часов в голосе с 15 декабря'),
  midnight: () => t('Зайти в голос 1 января до 8:00')
};

/** The hat's name, e.g. «Рожки с гирляндой». */
export const hatName = (hat: HatId): string => NAMES[hat]();

/** How the hat is earned, e.g. «За звонок втроём». */
export const hatRule = (hat: HatId): string => RULES[hat]();

/** The card text for someone else's hat. Accounts get «Выбрать свою шапку»; guests «Примерить шапку» once the try-on is registered. */
export function useHatHint() {
  const session = useSessionStore();
  const section = useHatSectionStore();
  const tryOn = useGuestTryOnStore();

  function hatHint(hat: HatId | null | undefined): HatHintCopy | undefined {
    if (!hat) return undefined;
    const canTry = section.guestTryOn && !tryOn.promptUp;
    const actionLabel = session.user ? t('Выбрать свою шапку') : canTry ? t('Примерить шапку') : undefined;
    return { label: NAMES[hat](), rule: RULES[hat](), actionLabel };
  }

  function hatAction(): void {
    if (session.user) section.request();
    else section.guestTryOn?.();
  }

  return { hatHint, hatAction };
}
