import { MEANINGFUL_ACTIONS, type MeaningfulAction } from '@voiceroom/shared/contracts/metrics';
import { FIRST_DAY, VOICE_COVERAGE_START, moscowDay, moscowMidnight, moscowWeek } from './metrics-calendar.policy.ts';
import type { HistoricalStay } from './live-groups.policy.ts';

export type PersonNamespace = 'account' | 'guest';
export type ActivityEvent = { person: string; at: number; action: MeaningfulAction };
export type ConnectedDay = { person: string; day: number };
export type Registration = { person: string; at: number };

export function personKey(namespace: PersonNamespace, id: string): string {
  return `${namespace}:${id}`;
}

function identity(key: string) {
  return key.startsWith('account:')
    ? ({ namespace: 'account', id: key.slice(8) } as const)
    : ({ namespace: 'guest', id: key.slice(6) } as const);
}

type Milestone = { first: number; last: number; voice: number | null; registered: number | null };
type ActivityByDay = Map<number, Map<string, Set<MeaningfulAction>>>;

export function voiceActivityDays(stay: Pick<HistoricalStay, 'joined' | 'left' | 'segments'>) {
  let remaining = 60_000;
  const days = new Set<number>();
  for (const { joined, left } of stay.segments ?? [stay]) {
    const firstMinute = joined + remaining;
    remaining = Math.max(0, remaining - (left - joined));
    if (firstMinute > left || left < VOICE_COVERAGE_START) continue;
    const first = moscowDay(Math.max(firstMinute, VOICE_COVERAGE_START));
    const last = Math.max(first, moscowDay(left - 1));
    for (let day = first; day <= last; day++) days.add(day);
  }
  return [...days];
}

export function collectHistory(
  registrations: Registration[],
  connected: ConnectedDay[],
  stays: (HistoricalStay & { lastSeen?: number })[],
  actions: ActivityEvent[]
) {
  const milestones = new Map<string, Milestone>();
  const activity: ActivityByDay = new Map();
  const connectedByDay = new Map<number, Set<string>>();

  function observe(person: string, first: number, last = first): Milestone {
    let milestone = milestones.get(person);
    if (!milestone) {
      milestone = { first, last, voice: null, registered: null };
      milestones.set(person, milestone);
    }
    milestone.first = Math.min(milestone.first, first);
    milestone.last = Math.max(milestone.last, last);
    return milestone;
  }

  function act(person: string, day: number, action: MeaningfulAction) {
    let people = activity.get(day);
    if (!people) {
      people = new Map();
      activity.set(day, people);
    }
    let personActions = people.get(person);
    if (!personActions) {
      personActions = new Set();
      people.set(person, personActions);
    }
    personActions.add(action);
  }

  for (const { person, at } of registrations) observe(person, at).registered = at;
  for (const { person, day } of connected) {
    const registeredAt = milestones.get(person)?.registered;
    observe(person, Math.max(moscowMidnight(day), registeredAt ?? -Infinity));
    if (day < FIRST_DAY) continue;
    let people = connectedByDay.get(day);
    if (!people) {
      people = new Set();
      connectedByDay.set(day, people);
    }
    people.add(person);
  }

  for (const stay of stays) {
    const { person, joined, left, lastSeen, kind } = stay;
    if (person === null || kind === 'meet') continue;
    const milestone = observe(person, joined, lastSeen ?? left);
    milestone.voice = Math.min(milestone.voice ?? joined, joined);
    for (const day of voiceActivityDays(stay)) act(person, day, 'voice');
  }

  for (const { person, at, action } of actions) {
    observe(person, at);
    if (at >= VOICE_COVERAGE_START) act(person, moscowDay(at), action);
  }

  return { milestones, activity, connectedByDay };
}

export function milestoneRows(milestones: Map<string, Milestone>) {
  return Array.from(milestones, ([person, { first, last, voice, registered }]) => {
    const { namespace, id } = identity(person);
    return {
      namespace,
      person_id: id,
      first_seen_at: new Date(first),
      first_voice_at: voice === null ? null : new Date(voice),
      registered_at: registered === null ? null : new Date(registered),
      last_seen_at: new Date(last),
      coverage_partial: namespace === 'guest' || registered === null || registered < VOICE_COVERAGE_START,
      source_from: new Date(Math.min(last, Math.max(VOICE_COVERAGE_START, registered ?? -Infinity))),
      source_through: new Date(last)
    };
  });
}

function distinctPeople() {
  return { all: new Set<string>(), accounts: new Set<string>() };
}

export function meaningfulWindow(
  activity: ActivityByDay,
  last: number,
  days: number,
  resolve = (person: string) => person
) {
  const total = distinctPeople();
  const breakdown = new Map(MEANINGFUL_ACTIONS.map((action) => [action, distinctPeople()]));
  for (let day = last - days + 1; day <= last; day++) {
    for (const [person, actions] of activity.get(day) ?? []) {
      const account = identity(person).namespace === 'account';
      total.all.add(resolve(person));
      if (account) total.accounts.add(person);
      for (const action of actions) {
        const people = breakdown.get(action);
        people?.all.add(resolve(person));
        if (account) people?.accounts.add(person);
      }
    }
  }
  return {
    people: total.all.size,
    accounts: total.accounts.size,
    actions: Object.fromEntries(
      Array.from(breakdown, ([action, { all, accounts }]) => [action, { people: all.size, accounts: accounts.size }])
    )
  };
}

export function connectedWindow(connected: Map<number, Set<string>>, last: number, days: number): number {
  const distinct = new Set<string>();
  for (let day = last - days + 1; day <= last; day++) {
    for (const person of connected.get(day) ?? []) distinct.add(person);
  }
  return distinct.size;
}

export function retentionCohorts(firstSeen: ReadonlyMap<string, number>): Map<number, Set<string>> {
  const cohorts = new Map<number, Set<string>>();
  for (const [person, first] of firstSeen) {
    if (first < VOICE_COVERAGE_START) continue;
    const week = moscowWeek(moscowDay(first));
    let cohort = cohorts.get(week);
    if (!cohort) {
      cohort = new Set();
      cohorts.set(week, cohort);
    }
    cohort.add(person);
  }
  return cohorts;
}

export function retained(cohort: Set<string>, activity: ActivityByDay, first: number, today: number): number | null {
  if (first > today) return null;
  const active = new Set<string>();
  for (let day = first; day < first + 7 && day <= today; day++) {
    for (const person of activity.get(day)?.keys() ?? []) {
      if (cohort.has(person)) active.add(person);
    }
  }
  return active.size;
}
