import type { MessageKey } from './catalog-en.ts';

/** Context-specific keys retain the original compact Russian button copy. */
export const russian: Partial<Record<MessageKey, string>> = {
  'Обновить страницу': 'Обновить',
  'Войти в комнату': 'Войти',
  'Выход из аккаунта': 'Выйти'
};
