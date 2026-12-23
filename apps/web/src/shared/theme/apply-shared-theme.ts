// «Применить» in the compare dialog: select the theme with this code, adding it
// when the device has none, and offer the way back.

import { useToastUiStore } from '@voiceroom/call/engine/core/toast-ui.store';
import type { ThemeSeed } from '@voiceroom/ui-kit/theme-colors';
import { t } from '@/shared/i18n';
import { existingTheme } from './theme-match';
import { useThemeStore } from './theme.store';

export function applySharedTheme(seed: ThemeSeed, name: string): void {
  const store = useThemeStore();
  const toasts = useToastUiStore();
  const saveFailed = () => toasts.showToastUi(t('Не удалось сохранить тему на устройстве'), { variant: 'error' });

  const previous = store.active.id;
  const existing = existingTheme(store.themes, seed);
  const saved = existing ? store.select(existing.id) : store.add({ name, seed, css: '' });
  // Asking for a theme ends safe mode; `add` alone would leave it hidden.
  store.leaveSafeMode();
  if (!saved) {
    saveFailed();
    return;
  }
  const added = existing ? null : store.active.id;
  toasts.showToastUi(t('Тема добавлена. Прежняя осталась в настройках.'), {
    duration: 8000,
    actionLabel: t('Вернуть прежнюю'),
    action: () => {
      if (!store.themes.some(({ id }) => id === previous)) return;
      const selected = store.select(previous);
      const removed = added === null || !store.themes.some(({ id }) => id === added) || store.remove(added);
      if (!selected || !removed) saveFailed();
    }
  });
}
