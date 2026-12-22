// The admin app's sections, their addresses, the menu groups they sit in and
// who may open each. An account's card has its own address under the accounts
// section, and a call's page under the calls section.

import type { StaffPermission } from '@voiceroom/shared/contracts/staff';

export const ADMIN_TABS = [
  'overview',
  'acquisition',
  'audience',
  'quality',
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

/** The menu's groups; the first has no heading. Their sections follow the order of ADMIN_TABS. */
export const TAB_GROUPS: readonly { label: string | null; tabs: readonly AdminTab[] }[] = [
  { label: null, tabs: ['overview'] },
  { label: 'Аналитика', tabs: ['acquisition', 'audience', 'quality', 'system'] },
  { label: 'Модерация', tabs: ['accounts', 'calls', 'rooms', 'widgets', 'support', 'reports'] },
  { label: 'Команда', tabs: ['staff'] }
];

export const TAB_LABELS: Record<AdminTab, string> = {
  overview: 'Обзор',
  acquisition: 'Привлечение',
  audience: 'Аудитория',
  quality: 'Качество',
  system: 'Сервер',
  accounts: 'Пользователи',
  calls: 'Звонки',
  rooms: 'Комнаты',
  widgets: 'Виджеты',
  support: 'Поддержка',
  reports: 'Жалобы',
  staff: 'Сотрудники'
};

/** The page title where it says more than the menu entry. */
export const TAB_TITLES: Record<AdminTab, string> = { ...TAB_LABELS };

export const TAB_PERMISSIONS: Record<AdminTab, StaffPermission> = {
  overview: 'stats.view',
  acquisition: 'stats.view',
  audience: 'stats.view',
  quality: 'stats.view',
  system: 'stats.view',
  accounts: 'accounts.view',
  calls: 'rooms.view',
  rooms: 'rooms.view',
  widgets: 'rooms.view',
  support: 'support.reply',
  reports: 'reports.review',
  staff: 'staff.manage'
};

/** One page of a section: a real address, shown as a tab under the page title. */
export interface AdminView {
  id: string;
  label: string;
  permission: StaffPermission;
}

/**
 * The sections made of several pages. The first view is the section's own address
 * ("/audience"); the others follow it ("/audience/retention").
 */
export const TAB_VIEWS: Partial<Record<AdminTab, readonly AdminView[]>> = {
  acquisition: [
    { id: 'site', label: 'Сайт', permission: 'stats.view' },
    { id: 'room-creation', label: 'Создание комнат', permission: 'stats.view' },
    { id: 'desktop', label: 'Desktop', permission: 'stats.view' },
    { id: 'funnel', label: 'Воронка', permission: 'stats.view' }
  ],
  audience: [
    { id: 'activity', label: 'Активность', permission: 'stats.view' },
    { id: 'retention', label: 'Возвращаемость', permission: 'stats.view' },
    { id: 'people', label: 'Люди', permission: 'people.view' }
  ],
  quality: [
    { id: 'connection', label: 'Связь', permission: 'stats.view' },
    { id: 'feedback', label: 'Отзывы', permission: 'stats.view' }
  ]
};

/** The views of a section this role may open, in tab order; empty for a section without views. */
export function viewsOf(tab: AdminTab, permissions: readonly StaffPermission[]): AdminView[] {
  return (TAB_VIEWS[tab] ?? []).filter((view) => permissions.includes(view.permission));
}

/** Where a section opens: its first view this role may open, or none for a section without views. */
export function firstView(tab: AdminTab, permissions: readonly StaffPermission[]): string | null {
  return viewsOf(tab, permissions)[0]?.id ?? null;
}

/** An address that is not any more: it is replaced by its new one. */
const LEGACY_PATHS: Readonly<Record<string, AdminLocation>> = {
  '/product': { tab: 'audience', accountId: null },
  '/people': { tab: 'audience', view: 'people', accountId: null },
  '/feedback': { tab: 'quality', view: 'feedback', accountId: null }
};

/** A call's page: a finished one by its id, or the one going on in a room. */
export type CallRef = { kind: 'finished'; callId: string } | { kind: 'live'; roomId: string };

export interface AdminLocation {
  tab: AdminTab;
  /** The page of a section made of several; absent for the section's own address. */
  view?: string | undefined;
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
  const legacy = LEGACY_PATHS[pathname.replace(/(?<=.)\/$/, '')];
  if (legacy) return legacy;
  const viewed = /^\/([^/]+)\/([^/]+)\/?$/.exec(pathname);
  if (viewed?.[1] && viewed[2] && isTab(viewed[1])) {
    const view = TAB_VIEWS[viewed[1]]?.find(({ id }) => id === viewed[2]);
    return view ? { tab: viewed[1], view: view.id, accountId: null } : { tab: 'overview', accountId: null };
  }
  const name = /^\/([^/]*)\/?$/.exec(pathname)?.[1] ?? '';
  return { tab: isTab(name) ? name : 'overview', accountId: null };
}

export function pathOf({ tab, view, accountId, call, historyRoomId }: AdminLocation): string {
  if (tab === 'calls' && call) {
    return call.kind === 'live'
      ? `/calls/live/${encodeURIComponent(call.roomId)}`
      : `/calls/calls/${encodeURIComponent(call.callId)}`;
  }
  if (tab === 'calls' && historyRoomId) return `/calls/history/${encodeURIComponent(historyRoomId)}`;
  if (tab === 'accounts' && accountId) return `/accounts/${encodeURIComponent(accountId)}`;
  if (view && TAB_VIEWS[tab]?.[0]?.id !== view) return `/${tab}/${view}`;
  return tab === 'overview' ? '/' : `/${tab}`;
}

/** The sections this role may open, in the panel's order. */
export function allowedTabs(permissions: readonly StaffPermission[]): AdminTab[] {
  return ADMIN_TABS.filter((tab) =>
    TAB_VIEWS[tab] ? viewsOf(tab, permissions).length > 0 : permissions.includes(TAB_PERMISSIONS[tab])
  );
}

/** Whether an address is an old one that a new address replaces. */
export function isLegacyPath(pathname: string): boolean {
  return pathname.replace(/(?<=.)\/$/, '') in LEGACY_PATHS;
}
