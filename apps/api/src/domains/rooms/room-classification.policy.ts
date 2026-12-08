export type HistoryRoomKind = 'static_main' | 'temporary_main' | 'widget' | 'call' | 'meet';

export function classifyHistoryRoom(kind: string | null, isStatic: boolean | null): HistoryRoomKind | null {
  if (kind === 'widget' || kind === 'call' || kind === 'meet' || kind === 'static_main' || kind === 'temporary_main') {
    return kind;
  }
  if (kind === 'main' && isStatic !== null) return isStatic ? 'static_main' : 'temporary_main';
  return null;
}
