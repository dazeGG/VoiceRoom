// The names and visible values of the theme colours, and which of them differ
// between two themes.

import { colorDistance, themeColors, type ThemeColorKey, type ThemeSeed } from '@voiceroom/ui-kit/theme-colors';
import { t } from '@/shared/i18n';

/** Smaller differences (in OKLab) are hardly seen. */
const VISIBLE_DISTANCE = 0.02;
/** The default line: white at 7% over the background. */
const LINE_ALPHA = 0.07;

export interface ColorChange {
  key: ThemeColorKey | 'accent';
  label: string;
  before: string;
  after: string;
}

function lineOver(background: string): string {
  return (
    '#' +
    [1, 3, 5]
      .map((offset) => {
        const channel = Number.parseInt(background.slice(offset, offset + 2), 16);
        return Math.round(channel + (255 - channel) * LINE_ALPHA)
          .toString(16)
          .padStart(2, '0');
      })
      .join('')
  );
}

/** The colours as they are seen: a default line is translucent white, not white. */
export function seenColors(seed: ThemeSeed) {
  const colors = themeColors(seed);
  return seed.overrides.line ? colors : { ...colors, line: lineOver(colors.bg) };
}

export function themeColorLabel(key: ThemeColorKey | 'accent'): string {
  const labels: Record<ThemeColorKey | 'accent', () => string> = {
    accent: () => t('Акцент'),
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

/** The most noticeable first. */
const CHANGE_ORDER: ReadonlyArray<ThemeColorKey | 'accent'> = [
  'accent',
  'speaking',
  'ink',
  'bg',
  'surface',
  'surface2',
  'surface3',
  'line',
  'text',
  'text2',
  'online',
  'danger',
  'warning'
];

export function colorChanges(before: ThemeSeed, after: ThemeSeed): ColorChange[] {
  const from = seenColors(before);
  const to = seenColors(after);
  return CHANGE_ORDER.filter((key) => colorDistance(from[key], to[key]) >= VISIBLE_DISTANCE).map((key) => ({
    key,
    label: themeColorLabel(key),
    before: from[key],
    after: to[key]
  }));
}
