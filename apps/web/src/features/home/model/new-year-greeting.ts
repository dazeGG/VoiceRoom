import { seasonNow } from '@/shared/season/clock';
import { isNewYearsDay, newYearMidnight } from '@/shared/season/midnight';
import { readStorage, writeStorage } from '@/shared/storage';
import { MET_STORAGE_KEY } from '@/features/room/new-year/midnight.store';

/** Per account: the lobby greeting of 1 January came once in this browser. */
export const LOBBY_GREETING_STORAGE_PREFIX = 'voiceroom.newYearLobbyGreeting.';

/** Whether the greeting is still owed: 1 January, not shown yet, and midnight was not met in a call here. */
export function lobbyGreetingDue(userId: string): boolean {
  return (
    isNewYearsDay(seasonNow()) &&
    !readStorage(`${LOBBY_GREETING_STORAGE_PREFIX}${userId}`) &&
    readStorage(MET_STORAGE_KEY) !== String(newYearMidnight())
  );
}

export function markLobbyGreetingShown(userId: string): void {
  writeStorage(`${LOBBY_GREETING_STORAGE_PREFIX}${userId}`, '1');
}
