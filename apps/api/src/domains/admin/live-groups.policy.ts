import type { HistoryRoomKind } from '../rooms/room-classification.policy.ts';
import type { PresenceSegment } from './metrics-presence.repository.ts';

export type HistoricalStay = PresenceSegment & {
  room: string | null;
  kind: HistoryRoomKind | null;
  person: string | null;
  segments?: readonly PresenceSegment[];
};

type GroupKind = Exclude<HistoryRoomKind, 'call' | 'meet'> | 'unknown';
type Interval = { person: string; from: number; to: number };

function clip(stay: HistoricalStay, from: number, through: number) {
  return (stay.segments ?? [stay]).flatMap(({ joined, left }) => {
    const start = Math.max(joined, from);
    const end = Math.min(left, through);
    const instant = joined === left && joined >= from && joined < through;
    return end > start || instant ? [{ start, end }] : [];
  });
}

function excluded(kind: HistoryRoomKind | null | undefined): kind is 'call' | 'meet' {
  return kind === 'call' || kind === 'meet';
}

export function changesLiveGroupInputs(
  existing: HistoricalStay[],
  stay: HistoricalStay,
  from: number,
  through: number
): boolean {
  const intervals = clip(stay, from, through);
  if (!intervals.length || excluded(stay.kind)) return false;
  const sameRoom = stay.room === null ? [] : existing.filter((other) => other.room === stay.room);
  const clipped = sameRoom.flatMap((other) =>
    clip(other, from, through).map((time) => ({ ...time, person: other.person, kind: other.kind }))
  );
  if (clipped.some((other) => excluded(other.kind))) return false;
  if (stay.person === null) return true;
  if (stay.room === null) return false;
  const samePerson = clipped.filter(({ person }) => person === stay.person).sort((a, b) => a.start - b.start);
  // Only count time that extends the person's union of clipped tabs.
  return intervals.some(({ start, end }) => {
    if (start === end) return false;
    if (stay.kind !== null && clipped.every((other) => other.kind === null)) return true;
    let throughExisting = start;
    for (const other of samePerson) {
      if (other.start > throughExisting) return true;
      throughExisting = Math.max(throughExisting, other.end);
      if (throughExisting >= end) return false;
    }
    return true;
  });
}

/** An active person's counter represents their tabs, while the map size represents people. */
function overlap(intervals: Interval[]) {
  const boundaries = intervals.flatMap(({ person, from, to }) => [
    { person, at: from, delta: 1 },
    { person, at: to, delta: -1 }
  ]);
  boundaries.sort((a, b) => a.at - b.at);

  const occupied = new Map<string, number>();
  const people = new Set<string>();
  let milliseconds = 0;
  let previous = boundaries[0]?.at ?? 0;
  for (const { person, at, delta } of boundaries) {
    if (at > previous && occupied.size >= 2) {
      milliseconds += at - previous;
      for (const member of occupied.keys()) people.add(member);
    }
    const tabs = (occupied.get(person) ?? 0) + delta;
    if (tabs > 0) occupied.set(person, tabs);
    else occupied.delete(person);
    previous = at;
  }
  return { people, milliseconds };
}

function totals() {
  return { rooms: 0, people: new Set<string>(), milliseconds: 0 };
}

function counts({ rooms, people, milliseconds }: ReturnType<typeof totals>) {
  return { rooms, people: people.size, overlapSeconds: milliseconds / 1000 };
}

export function liveGroups(
  stays: HistoricalStay[],
  from: number,
  through: number,
  resolveCount = (person: string) => person
) {
  const rooms = new Map<string, { kind: HistoryRoomKind | null; intervals: Interval[] }>();
  const unrecognized: { room: string | null; milliseconds: number }[] = [];
  for (const stay of stays) {
    const intervals = clip(stay, from, through);
    if (!intervals.length) continue;

    if (stay.room !== null) {
      let room = rooms.get(stay.room);
      if (!room) {
        room = { kind: stay.kind, intervals: [] };
        rooms.set(stay.room, room);
      }
      if (excluded(stay.kind) || room.kind === null) room.kind = stay.kind;
      if (stay.person !== null) {
        const person = resolveCount(stay.person);
        for (const { start, end } of intervals) {
          if (end > start) room.intervals.push({ person, from: start, to: end });
        }
      }
    }
    if (stay.person === null && !excluded(stay.kind)) {
      unrecognized.push({
        room: stay.room,
        milliseconds: intervals.reduce((ms, { start, end }) => ms + end - start, 0)
      });
    }
  }

  const kinds: Record<GroupKind, ReturnType<typeof totals>> = {
    static_main: totals(),
    temporary_main: totals(),
    widget: totals(),
    unknown: totals()
  };
  const headline = totals();
  for (const { kind, intervals } of rooms.values()) {
    if (excluded(kind)) continue;
    const { people, milliseconds } = overlap(intervals);
    if (milliseconds < 900_000) continue;
    for (const summary of [headline, kinds[kind ?? 'unknown']]) {
      summary.rooms++;
      summary.milliseconds += milliseconds;
      for (const member of people) summary.people.add(member);
    }
  }

  const unknown = unrecognized.filter(({ room }) => {
    const kind = room === null ? null : rooms.get(room)?.kind;
    return !excluded(kind);
  });
  return {
    ...counts(headline),
    roomKinds: {
      static_main: counts(kinds.static_main),
      temporary_main: counts(kinds.temporary_main),
      widget: counts(kinds.widget),
      unknown: counts(kinds.unknown)
    },
    unknownPersonStays: unknown.length,
    unknownPersonSeconds: unknown.reduce((total, stay) => total + stay.milliseconds, 0) / 1000
  };
}
