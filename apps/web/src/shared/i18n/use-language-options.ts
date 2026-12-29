import { APP_LOCALES, normalizeLocale } from '@voiceroom/shared/localization';
import { useLocaleStore } from './locale.store';

const names = { ru: 'Русский', en: 'English', fr: 'Français' };
const options = APP_LOCALES.map((value) => ({ value, label: names[value] }));

export function useLanguageOptions() {
  const locale = useLocaleStore();

  function select(value: string): Promise<void> | undefined {
    const selected = normalizeLocale(value);
    if (selected) return locale.select(selected);
  }

  return { locale, names, options, select };
}
