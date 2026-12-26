import type { HatId } from '@voiceroom/shared/contracts/hats';
import { t } from '@/shared/i18n';

export function hatLabel(hat: HatId | null): string {
  switch (hat) {
    case 'santa':
      return t('Красная');
    case 'knit':
      return t('Вязаная');
    case 'party':
      return t('Компания');
    case 'antlers':
      return t('Рожки с гирляндой');
    case 'midnight':
      return t('Новогодняя ночь');
    default:
      return t('Без шапки');
  }
}
