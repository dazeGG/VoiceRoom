import { MAX_METRICS_DAYS, type MetricsRange, type RoomCreationReport } from '@voiceroom/shared/contracts/metrics';
import { ROOM_CREATION_BUTTONS, RoomCreationButton } from '@voiceroom/shared/contracts/rooms';
import { Value } from 'typebox/value';
import type { Database } from '../../platform/db/kysely.ts';
import type { StaffCheck } from '../staff/staff-check.ts';
import { calendarDate } from './metrics-calendar.policy.ts';
import { reportDays } from './metrics-range.policy.ts';
import { readRoomCreations, roomCreationTrackingSince } from './metrics-room-creation.repository.ts';

export const roomCreationButton = (value: unknown) => (Value.Check(RoomCreationButton, value) ? value : 'unknown');

const emptyCounts = () => ({ total: 0, account: 0, guest: 0, permanent: 0, temporary: 0 });

export function createRoomCreationReport(staff: StaffCheck, database: () => Database, now = Date.now) {
  return async (actor: string, query: MetricsRange): Promise<RoomCreationReport | null> => {
    if (!(await staff.can(actor, 'stats.view'))) return null;
    const { from, to, start, end } = reportDays(query, new Date(now()), 30, MAX_METRICS_DAYS);
    const db = database();
    const trackingSince = await roomCreationTrackingSince(db);
    let counts: RoomCreationReport['counts'] = null;
    const buttons = new Map(
      [...ROOM_CREATION_BUTTONS, 'unknown' as const].map((button) => [button, { button, ...emptyCounts() }])
    );
    const byDate = new Map<string, number>();
    if (trackingSince !== null && trackingSince <= to) {
      counts = emptyCounts();
      for (const row of await readRoomCreations(db, from < trackingSince ? trackingSince : from, to)) {
        const count = Number(row.count);
        const creator = row.creator_kind === 'account' ? 'account' : 'guest';
        const room = row.room_kind === 'permanent' ? 'permanent' : 'temporary';
        const button = buttons.get(roomCreationButton(row.button));
        if (button) {
          button.total += count;
          button[creator] += count;
          button[room] += count;
        }
        counts.total += count;
        counts[creator] += count;
        counts[room] += count;
        byDate.set(row.date, (byDate.get(row.date) ?? 0) + count);
      }
    }
    const days = Array.from({ length: end - start + 1 }, (_, index) => {
      const date = calendarDate(start + index);
      return { date, total: trackingSince !== null && date >= trackingSince ? (byDate.get(date) ?? 0) : null };
    });
    return { ok: true, from, to, trackingSince, counts, buttons: counts ? [...buttons.values()] : [], days };
  };
}
