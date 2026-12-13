// The admin app's sections, their addresses, the menu groups they sit in and
// who may open each. An account's card has its own address under the accounts
// section, and a call's page under the calls section.

import type { StaffPermission } from '@voiceroom/shared/contracts/staff';

export const ADMIN_TABS = [
  'overview',
  'product',
  'people',
  'feedback',
  'system',
  'accounts',
  'calls',
  'rooms',
  'widgets',
  'support',
  'reports',
  'staff'
] as const;
export type AdminTab = (typeof ADMIN_TABS)[number];

/** The menu's groups; their sections follow the order of ADMIN_TABS. */
export const TAB_GROUPS: readonly { label: string; tabs: readonly AdminTab[] }[] = [
  { label: 'Аналитика', tabs: ['overview', 'product', 'people', 'feedback', 'system'] },
  { label: 'Модерация', tabs: ['accounts', 'calls', 'rooms', 'widgets', 'support', 'reports'] },
  { label: 'Команда', tabs: ['staff'] }
];

/** The top bar's title where it says more than the menu: the menu's "Отзывы" are of calls. */
export const TAB_TITLES: Record<AdminTab, string> = {
  overview: 'Обзор',
  product: 'Продукт',
  people: 'Люди',
  feedback: 'Отзывы о звонках',
  system: 'Сервер',
  accounts: 'Пользователи',
  calls: 'Звонки',
  rooms: 'Комнаты',
  widgets: 'Виджеты',
  support: 'Поддержка',
  reports: 'Жалобы',
  staff: 'Сотрудники'
};

export const TAB_LABELS: Record<AdminTab, string> = {
  overview: 'Обзор',
  product: 'Продукт',
  people: 'Люди',
  system: 'Сервер',
  accounts: 'Пользователи',
  calls: 'Звонки',
  rooms: 'Комнаты',
  widgets: 'Виджеты',
  support: 'Поддержка',
  reports: 'Жалобы',
  feedback: 'Отзывы',
  staff: 'Сотрудники'
};

export const TAB_PERMISSIONS: Record<AdminTab, StaffPermission> = {
  overview: 'stats.view',
  product: 'stats.view',
  people: 'people.view',
  system: 'stats.view',
  accounts: 'accounts.view',
  calls: 'rooms.view',
  rooms: 'rooms.view',
  widgets: 'rooms.view',
  support: 'support.reply',
  reports: 'reports.review',
  feedback: 'stats.view',
  staff: 'staff.manage'
};

/** A call's page: a finished one by its id, or the one going on in a room. */
export type CallRef = { kind: 'finished'; callId: string } | { kind: 'live'; roomId: string };

export interface AdminLocation {
  tab: AdminTab;
  accountId: string | null;
  call?: CallRef;
  historyRoomId?: string;
}

function isTab(value: string): value is AdminTab {
  return ADMIN_TABS.some((tab) => tab === value);
}

/** The decoded text, or null when it is not valid percent-encoding. */
function decoded(text: string): string | null {
  try {
    return decodeURIComponent(text);
  } catch {
    return null;
  }
}

/**
 * A call or a room's history lives under "/calls". Older "/rooms" deep links still open it.
 */
export function locationFromPath(pathname: string, search = ''): AdminLocation {
  const callPage = /^\/(?:calls|rooms)\/(calls|live)\/([^/]+)\/?$/.exec(pathname);
  if (callPage?.[2]) {
    const id = decoded(callPage[2]);
    if (id === null) return { tab: 'overview', accountId: null };
    const call: CallRef = callPage[1] === 'live' ? { kind: 'live', roomId: id } : { kind: 'finished', callId: id };
    return { tab: 'calls', accountId: null, call };
  }
  const history = /^\/(?:calls|rooms)\/history\/([^/]+)\/?$/.exec(pathname);
  if (history?.[1]) {
    const historyRoomId = decoded(history[1]);
    return historyRoomId === null
      ? { tab: 'overview', accountId: null }
      : { tab: 'calls', accountId: null, historyRoomId };
  }
  if (/^\/rooms(?:\/calls)?\/?$/.test(pathname)) {
    const historyRoomId = new URLSearchParams(search).get('roomId');
    if (historyRoomId) return { tab: 'calls', accountId: null, historyRoomId };
    if (/^\/rooms\/calls\/?$/.test(pathname)) return { tab: 'calls', accountId: null };
  }
  const card = /^\/accounts\/([^/]+)\/?$/.exec(pathname);
  if (card?.[1]) {
    const accountId = decoded(card[1]);
    return accountId === null ? { tab: 'overview', accountId: null } : { tab: 'accounts', accountId };
  }
  const name = /^\/([^/]*)\/?$/.exec(pathname)?.[1] ?? '';
  return { tab: isTab(name) ? name : 'overview', accountId: null };
}

export function pathOf({ tab, accountId, call, historyRoomId }: AdminLocation): string {
  if (tab === 'calls' && call) {
    return call.kind === 'live'
      ? `/calls/live/${encodeURIComponent(call.roomId)}`
      : `/calls/calls/${encodeURIComponent(call.callId)}`;
  }
  if (tab === 'calls' && historyRoomId) return `/calls/history/${encodeURIComponent(historyRoomId)}`;
  if (tab === 'accounts' && accountId) return `/accounts/${encodeURIComponent(accountId)}`;
  return tab === 'overview' ? '/' : `/${tab}`;
}

/** The sections this role may open, in the panel's order. */
export function allowedTabs(permissions: readonly StaffPermission[]): AdminTab[] {
  return ADMIN_TABS.filter((tab) => permissions.includes(TAB_PERMISSIONS[tab]));
}
