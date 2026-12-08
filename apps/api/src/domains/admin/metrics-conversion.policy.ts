import { ENTRY_SOURCES, type EntrySource } from '@voiceroom/shared/contracts/metrics';
import { personKey } from './metrics-activity.policy.ts';
import { DAY_MS, moscowDay, moscowWeek } from './metrics-calendar.policy.ts';

export const ENTRY_WINDOW_MS = 30 * DAY_MS;
export const LINK_DELAY_MS = 2 * 60_000;
export const WEAK_LINK_WINDOW_MS = 90 * DAY_MS;
const ACTIVATION_MS = 5 * 60_000;

export type IdentityLink = {
  guest: string;
  account: string;
  at: number;
  funnelCreditFrozen?: boolean;
  roomCreditFrozen?: boolean;
};

export function identityResolver(strong: IdentityLink[], weak: IdentityLink[], reference: number) {
  const claimed = new Map(strong.filter(({ at }) => at <= reference).map(({ guest, account }) => [guest, account]));
  const observed = new Map<string, string | null>();
  for (const { guest, account, at } of weak) {
    if (at > reference || at <= reference - WEAK_LINK_WINDOW_MS || claimed.has(guest)) continue;
    if (!observed.has(guest)) observed.set(guest, account);
    else if (observed.get(guest) !== account) observed.set(guest, null);
  }
  return (person: string) => {
    const guest = person.startsWith('guest:') ? person.slice(6) : '';
    const account = claimed.get(guest) ?? observed.get(guest);
    return account ? personKey('account', account) : person;
  };
}

type RoomEvent = { person: string; room: string; at: number };
type Creator = { person: string | null; room: string; at: number };
type Stay = RoomEvent & { left: number };
type Registration = { account: string; source: EntrySource; at: number };

export type ConversionInput = {
  opens: RoomEvent[];
  attempts: RoomEvent[];
  stays: Stay[];
  creators: Creator[];
  strong: IdentityLink[];
  registrations: Registration[];
};

function byRoom<T extends { room: string }>(events: T[]) {
  const grouped = new Map<string, T[]>();
  for (const event of events) {
    const existing = grouped.get(event.room);
    if (existing) existing.push(event);
    else grouped.set(event.room, [event]);
  }
  return grouped;
}

/** Find the first five continuous minutes of overlap for this entrant. */
function activation(person: string, stays: Stay[], from: number, through: number): number | null {
  const peerIntervals = stays.filter((stay) => stay.person !== person);
  const overlap = stays
    .filter((stay) => stay.person === person)
    .flatMap((own) =>
      peerIntervals.flatMap((peer) => {
        const start = Math.max(from, own.at, peer.at);
        const end = Math.min(through, own.left, peer.left);
        return end > start ? [{ start, end }] : [];
      })
    );
  overlap.sort((a, b) => a.start - b.start);
  let start = -Infinity;
  let end = -Infinity;
  for (const interval of overlap) {
    if (interval.start > end) start = interval.start;
    end = Math.max(interval.end, end);
    if (end - start >= ACTIVATION_MS) return start + ACTIVATION_MS;
  }
  return null;
}

function creatorTotals() {
  return { roomsCreated: 0, arrived: new Set<string>(), joined: new Set<string>(), converted: new Set<string>() };
}

function totals() {
  return {
    entry: new Set<string>(),
    attempt: new Set<string>(),
    admission: new Set<string>(),
    activation: new Set<string>(),
    strictRegistration: new Set<string>(),
    withoutActivation: 0,
    sources: Object.fromEntries(ENTRY_SOURCES.map((source) => [source, 0])),
    known: creatorTotals(),
    unknown: creatorTotals(),
    creators: new Map<string, ReturnType<typeof creatorTotals>>(),
    funnelCredits: new Set<string>(),
    roomCredits: new Set<string>()
  };
}

export function conversionWeeks(input: ConversionInput, asOf: number) {
  const resolve = identityResolver(input.strong, [], asOf);
  const attempts = byRoom(input.attempts.map((event) => ({ ...event, person: resolve(event.person) })));
  const stays = byRoom(input.stays.map((stay) => ({ ...stay, person: resolve(stay.person) })));
  const creators = new Map(input.creators.map((creator) => [creator.room, creator.person]));
  const weeks = new Map<number, ReturnType<typeof totals>>();
  const weekOf = (at: number) => {
    const week = moscowWeek(moscowDay(at));
    const existing = weeks.get(week);
    if (existing) return existing;
    const created = totals();
    weeks.set(week, created);
    return created;
  };
  const strong = input.strong.filter((link) => link.at <= asOf);
  const links = new Map(strong.map((link) => [link.guest, link]));
  const strict = new Set(strong.filter((link) => link.funnelCreditFrozen).map((link) => link.account));
  const credited = new Set(strong.filter((link) => link.roomCreditFrozen).map((link) => link.account));
  const lastEntry = new Map<string, Map<string, number>>();

  function forCreator(week: ReturnType<typeof totals>, person: string) {
    const key = resolve(person);
    const existing = week.creators.get(key);
    if (existing) return existing;
    const created = creatorTotals();
    week.creators.set(key, created);
    return created;
  }

  for (const { person, at } of input.creators) {
    const week = weekOf(at);
    if (person) {
      week.known.roomsCreated++;
      forCreator(week, person).roomsCreated++;
    } else week.unknown.roomsCreated++;
  }

  for (const open of [...input.opens].sort((a, b) => a.at - b.at || a.room.localeCompare(b.room))) {
    const person = resolve(open.person);
    let roomEntries = lastEntry.get(open.room);
    if (!roomEntries) {
      roomEntries = new Map();
      lastEntry.set(open.room, roomEntries);
    }
    const last = roomEntries.get(person);
    if (last !== undefined && last + ENTRY_WINDOW_MS > open.at) continue;
    roomEntries.set(person, open.at);

    const closes = open.at + ENTRY_WINDOW_MS;
    const through = Math.min(closes, asOf);
    const week = weekOf(open.at);
    const roomStays = stays.get(open.room) ?? [];
    const attempt = attempts
      .get(open.room)
      ?.find(
        (event) =>
          event.person === person &&
          event.at >= open.at - LINK_DELAY_MS &&
          (last === undefined || event.at >= last + ENTRY_WINDOW_MS) &&
          event.at <= through &&
          event.at < closes
      );
    const joined = roomStays.find(
      (stay) => stay.person === person && stay.at >= open.at - LINK_DELAY_MS && stay.at <= through && stay.at < closes
    );
    const admitted =
      attempt && roomStays.find((stay) => stay.person === person && stay.at >= attempt.at && stay.at < closes);
    const activated = admitted ? activation(person, roomStays, admitted.at, through) : null;
    week.entry.add(person);
    if (attempt) week.attempt.add(person);
    if (admitted) week.admission.add(person);
    if (activated !== null) week.activation.add(person);
    if (!open.person.startsWith('guest:')) continue;

    const link = links.get(open.person.slice(6));
    if (link && activated !== null && link.at >= activated && link.at < closes && !strict.has(link.account)) {
      week.strictRegistration.add(person);
      strict.add(link.account);
      week.funnelCredits.add(link.guest);
    }

    const creator = creators.get(open.room);
    if (creator && resolve(creator) === person) continue;
    const buckets = creator ? [week.known, forCreator(week, creator)] : [week.unknown];
    const converted = link && link.at >= open.at && link.at < closes && !credited.has(link.account);
    for (const bucket of buckets) {
      bucket.arrived.add(person);
      if (joined) bucket.joined.add(person);
      if (converted) bucket.converted.add(person);
    }
    if (converted) {
      credited.add(link.account);
      week.roomCredits.add(link.guest);
    }
  }

  for (const { account, source, at } of input.registrations) {
    const week = weekOf(at);
    week.sources[source] = (week.sources[source] ?? 0) + 1;
    if (!strict.has(account)) week.withoutActivation++;
  }

  return weeks;
}

export function conversionTotals(week = totals()) {
  const counts = (bucket: typeof week.known) => ({
    roomsCreated: bucket.roomsCreated,
    guestArrivals: bucket.arrived.size,
    guestJoins: bucket.joined.size,
    linkedRegistrations: bucket.converted.size
  });
  return {
    funnel: {
      entries: week.entry.size,
      attempts: week.attempt.size,
      admissions: week.admission.size,
      activations: week.activation.size
    },
    registration: {
      afterActivation: week.strictRegistration.size,
      withoutActivation: week.withoutActivation
    },
    sources: week.sources,
    virality: {
      knownCreators: counts(week.known),
      unknownCreators: counts(week.unknown),
      creators: [...week.creators.values()]
        .map(counts)
        .sort(
          (a, b) =>
            b.roomsCreated - a.roomsCreated ||
            b.guestArrivals - a.guestArrivals ||
            b.guestJoins - a.guestJoins ||
            b.linkedRegistrations - a.linkedRegistrations
        )
    }
  };
}
