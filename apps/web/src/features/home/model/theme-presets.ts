// Copy and starting colours of the theme editor. Functions, so the names follow
// the language the user switches to.
import type { ColorPreset } from '@voiceroom/ui-kit/components';
import type { ThemeColorKey } from '@voiceroom/ui-kit/theme-colors';
import { t } from '@/shared/i18n';

export function accentPresets(): ColorPreset[] {
  return [
    { label: 'Volt', value: '#c9f558' },
    { label: 'Ice', value: '#66d5f7' },
    { label: 'Coral', value: '#ff8c69' },
    { label: t('Фиолетовый'), value: '#b8a1ff' },
    { label: t('Розовый'), value: '#ff8fc0' },
    { label: t('Жёлтый'), value: '#f7c65a' },
    { label: t('Зелёный'), value: '#5fe0b0' },
    { label: t('Синий'), value: '#8fb4ff' }
  ];
}

export function backgroundPresets(): ColorPreset[] {
  return [
    { label: t('Графитовый'), value: '#0c0d0f' },
    { label: t('Фиолетовый'), value: '#13111c' },
    { label: t('Синий'), value: '#0b1526' },
    { label: t('Зелёный'), value: '#0c1a12' },
    { label: t('Бирюзовый'), value: '#07191c' },
    { label: t('Пурпурный'), value: '#1d1222' },
    { label: t('Красный'), value: '#210f14' },
    { label: t('Коричневый'), value: '#1c140c' }
  ];
}

export function themeColorLabel(key: ThemeColorKey): string {
  const labels: Record<ThemeColorKey, () => string> = {
    bg: () => t('Фон'),
    surface: () => t('Панели'),
    surface2: () => t('Карточки'),
    surface3: () => t('Выбранный пункт'),
    line: () => t('Линии'),
    text: () => t('Основной текст'),
    text2: () => t('Второстепенный текст'),
    ink: () => t('Текст на акценте'),
    speaking: () => t('Кто говорит'),
    online: () => t('В сети'),
    danger: () => t('Опасное действие'),
    warning: () => t('Предупреждение')
  };
  return labels[key]();
}
