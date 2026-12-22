import type { RoomCreationButton } from '@voiceroom/shared/contracts/rooms';
import type { Database } from '../../platform/db/kysely.ts';
import { calendarDate, moscowDay } from './metrics-calendar.policy.ts';

export function recordRoomCreation(
  db: Database,
  at: Date,
  button: RoomCreationButton | 'unknown',
  creator: 'account' | 'guest',
  room: 'permanent' | 'temporary'
) {
  return db
    .insertInto('metrics_room_creation_days')
    .values({ day: calendarDate(moscowDay(+at)), button, creator_kind: creator, room_kind: room, count: 1 })
    .onConflict((conflict) =>
      conflict
        .columns(['day', 'button', 'creator_kind', 'room_kind'])
        .doUpdateSet((eb) => ({ count: eb('metrics_room_creation_days.count', '+', 1) }))
    )
    .execute();
}

export async function roomCreationTrackingSince(db: Database) {
  const first = await db
    .selectFrom('metrics_room_creation_days')
    .select((eb) => eb.cast<string>('day', 'text').as('date'))
    .orderBy('day')
    .limit(1)
    .executeTakeFirst();
  return first?.date ?? null;
}

export function readRoomCreations(db: Database, from: string, to: string) {
  return db
    .selectFrom('metrics_room_creation_days')
    .select(['button', 'creator_kind', 'room_kind', 'count'])
    .select((eb) => eb.cast<string>('day', 'text').as('date'))
    .where((eb) => eb('day', '>=', eb.cast<Date>(eb.val(from), 'date')))
    .where((eb) => eb('day', '<=', eb.cast<Date>(eb.val(to), 'date')))
    .execute();
}
