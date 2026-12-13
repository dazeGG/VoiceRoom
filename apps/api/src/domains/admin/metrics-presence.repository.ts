import { sql, type RawBuilder } from 'kysely';
import type { HistoryRoomKind } from '../rooms/room-classification.policy.ts';

export type PresenceSegment = { joined: number; left: number };

export const presenceBounds = (stay: string, clipped = true) =>
  sql`metrics_presence_bounds(to_jsonb(${sql.ref(stay)}), ${clipped})`;

export const presenceSegments = (stay: string) => sql<PresenceSegment[]>`ARRAY(
  SELECT jsonb_build_object('joined', extract(epoch FROM start_at) * 1000, 'left', extract(epoch FROM end_at) * 1000)
  FROM ${presenceBounds(stay)} ORDER BY start_at
)`;

export const overlapsPresence = (stay: string, start: Date | RawBuilder<Date>, end: Date | RawBuilder<Date>) =>
  sql<boolean>`EXISTS (SELECT 1 FROM ${presenceBounds(stay)}
    WHERE start_at < end_at AND start_at < ${end} AND end_at > ${start})`;

export const metricsRoomKind = (stay: string, room: string) => sql<HistoryRoomKind | null>`metrics_history_room_kind(
  ${sql.ref(`${stay}.metrics_room_kind`)}, ${sql.ref(`${room}.kind`)}, ${sql.ref(`${room}.is_static`)}, ${sql.ref(`${stay}.room_kind`)}
)`;
