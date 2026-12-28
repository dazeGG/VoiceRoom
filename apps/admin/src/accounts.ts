// How the accounts section words things: the list's filters and columns, the
// block terms, and each entry of the administrators' log.

import {
  AccountsFilter,
  BlockDuration,
  type AccountsSort,
  type AdminActionEntry
} from '@voiceroom/shared/contracts/admin';
import { STAFF_ROLE_LABELS } from '@voiceroom/shared/contracts/staff';
import { formatDateTime } from './format.ts';

const FILTER_LABELS: Record<AccountsFilter, { label: string; short: string; hint?: string }> = {
  all: { label: 'Все', short: 'Все' },
  online: { label: 'В сети', short: 'В сети' },
  new: { label: 'Новые за неделю', short: 'Новые', hint: 'Зарегистрировались за последнюю неделю' },
  active: { label: 'Активные за неделю', short: 'Активные', hint: 'Заходили за последнюю неделю' },
  gone: { label: 'Пропавшие (2+ недели)', short: 'Пропавшие', hint: 'Не заходили две недели и дольше' },
  blocked: { label: 'Заблокированные', short: 'Заблокированные' },
  deleting: { label: 'Удаляются', short: 'Удаляются' },
  badged: { label: 'С отметкой', short: 'С отметкой' },
  trouble: {
    label: 'Плохая связь',
    short: 'Плохая связь',
    hint: 'Связь хуже нормы за 30 дней: от 5 % плохих минут'
  }
};

/** The list's filters in the contract's order: the full name, the short one for a segment and what it means. */
export const ACCOUNT_FILTERS = AccountsFilter.anyOf.map(({ const: value }) => ({ value, ...FILTER_LABELS[value] }));

/** The filters that sit in the row as segments; the others stay in a menu beside it. */
export const PRIMARY_FILTERS: readonly AccountsFilter[] = ['all', 'online', 'active', 'trouble', 'blocked'];

/** The list's columns that sort, and the order each starts in when picked. */
export const SORT_COLUMNS: { sort: AccountsSort; label: string; first: 'asc' | 'desc' }[] = [
  { sort: 'name', label: 'Аккаунт', first: 'asc' },
  { sort: 'lastSeen', label: 'Визит', first: 'desc' },
  { sort: 'created', label: 'Регистрация', first: 'desc' },
  { sort: 'activeDays', label: 'Дней', first: 'desc' },
  { sort: 'voice', label: 'Войс', first: 'desc' },
  { sort: 'quality', label: 'Связь за 30 дней', first: 'desc' },
  { sort: 'reports', label: 'Жалоб', first: 'desc' }
];

const DURATION_LABELS: Record<BlockDuration, string> = {
  day: 'Сутки',
  week: 'Неделя',
  month: 'Месяц',
  forever: 'Навсегда'
};

/** The block terms in the contract's order, the shortest first. */
export const BLOCK_DURATIONS = BlockDuration.anyOf.map(({ const: value }) => ({
  value,
  label: DURATION_LABELS[value]
}));

export function blockTerm(until: number | null): string {
  return until === null ? 'навсегда' : `до ${formatDateTime(until)}`;
}

function describeBadge(badge: AdminActionEntry['badge']): string {
  switch (badge) {
    case 'official':
      return 'Отмечен как официальный';
    case 'verified':
      return 'Отмечен как подтверждённый';
    case null:
      return 'Отметка снята';
  }
}

/** One log entry as a line: what was done, with its term, mark or role. */
export function describeAction(entry: AdminActionEntry): string {
  switch (entry.action) {
    case 'block':
      return `Блокировка ${blockTerm(entry.until)}`;
    case 'unblock':
      return 'Блокировка снята';
    case 'logout':
      return 'Все сеансы завершены';
    case 'delete':
      return 'Аккаунт отправлен на удаление';
    case 'cancel_deletion':
      return 'Удаление отменено';
    case 'badge':
      return describeBadge(entry.badge);
    case 'staff_role':
      return entry.role ? `Выдана роль: ${STAFF_ROLE_LABELS[entry.role]}` : 'Роль снята';
    case 'r_tester_accept':
      return 'Принятие в тест R';
    case 'r_tester_remove':
      return 'Удаление из теста R';
    case 'support_reply':
      return 'Ответ в поддержке от имени VoiceRoom';
    case 'support_note':
      return 'Заметка в поддержке';
    case 'support_resolve':
      return 'Обращение в поддержку отмечено решённым';
  }
}
