import { changesLiveGroupInputs, type HistoricalStay } from './live-groups.policy.ts';
import {
  collectHistory,
  connectedWindow,
  meaningfulWindow,
  retained,
  voiceActivityDays,
  type ActivityEvent,
  type ConnectedDay,
  type Registration
} from './metrics-activity.policy.ts';
import {
  FIRST_DAY,
  VOICE_COVERAGE_START,
  calendarDate,
  moscowDay,
  moscowMidnight,
  moscowWeek
} from './metrics-calendar.policy.ts';

type LateStay = HistoricalStay & { late: boolean };
type LateMark = ConnectedDay & { late: boolean };
type Source = 'voice' | 'socket';
type Sources = Partial<Record<Source, 'partial'>>;
type Effect = { count: number; sources: Sources; windows: Record<string, Sources> };
export type LateCounts = Map<string, Effect>;

const meaningfulWindows = [
  ['dau', 1],
  ['wau', 7],
  ['mau', 30]
] as const;
const connectedWindows = meaningfulWindows.slice(1);
const returnWeeks = [
  ['w1', 7],
  ['w2', 14],
  ['w4', 28]
] as const;

function addEffect(counts: LateCounts, date: string, source: Source, windows: string[] = []) {
  let effect = counts.get(date);
  if (!effect) {
    effect = { count: 0, sources: {}, windows: {} };
    counts.set(date, effect);
  }
  effect.count++;
  effect.sources[source] = 'partial';
  for (const window of windows) (effect.windows[window] ??= {})[source] = 'partial';
}

function cohortWeek(first: number) {
  return first >= VOICE_COVERAGE_START && Number.isFinite(first) ? moscowWeek(moscowDay(first)) : null;
}

export function lateHistoryEffects({
  registrations,
  marks,
  stays,
  actions,
  previousFirstSeen,
  frozen,
  asOf,
  processVoice,
  processSocket
}: {
  registrations: Registration[];
  marks: LateMark[];
  stays: LateStay[];
  actions: ActivityEvent[];
  previousFirstSeen: ReadonlyMap<string, number>;
  frozen: Record<'groups' | 'days' | 'connected' | 'cohorts', Set<string>>;
  asOf: number;
  processVoice: boolean;
  processSocket: boolean;
}) {
  const groups: LateCounts = new Map();
  const days: LateCounts = new Map();
  const connected: LateCounts = new Map();
  const cohorts: LateCounts = new Map();
  const acceptedStays = stays.filter((stay) => !stay.late);
  const acceptedMarks = marks.filter((mark) => !mark.late);
  const today = moscowDay(asOf);

  function personHistory(person: string) {
    return collectHistory(
      registrations.filter((row) => row.person === person),
      acceptedMarks.filter((row) => row.person === person),
      acceptedStays.filter((row) => row.person === person),
      actions.filter((row) => row.person === person)
    );
  }

  function countCohorts(
    person: string,
    source: Source,
    before: ReturnType<typeof personHistory>,
    after: ReturnType<typeof personHistory>
  ) {
    const prior = previousFirstSeen.get(person) ?? Infinity;
    const oldWeek = cohortWeek(Math.min(prior, before.milestones.get(person)?.first ?? Infinity));
    const newWeek = cohortWeek(Math.min(prior, after.milestones.get(person)?.first ?? Infinity));
    for (const week of new Set([oldWeek, newWeek])) {
      if (week === null || !frozen.cohorts.has(calendarDate(week))) continue;
      const members = new Set([person]);
      const changed = returnWeeks
        .filter(([, offset]) => {
          const wasRetained = oldWeek === week ? retained(members, before.activity, week + offset, today) : 0;
          const isRetained = newWeek === week ? retained(members, after.activity, week + offset, today) : 0;
          return wasRetained !== isRetained;
        })
        .map(([window]) => window);
      if (oldWeek !== newWeek || changed.length) addEffect(cohorts, calendarDate(week), source, changed);
    }
  }

  // Replay pending records against surviving detail and the preserved first sightings.
  for (const stay of processVoice ? stays.filter((row) => row.late) : []) {
    const first = moscowWeek(moscowDay(Math.max(stay.joined, VOICE_COVERAGE_START)));
    const last = moscowWeek(moscowDay(Math.max(stay.joined, stay.left - 1)));
    for (let week = first; week <= last; week += 7) {
      const date = calendarDate(week);
      if (
        frozen.groups.has(date) &&
        changesLiveGroupInputs(
          acceptedStays,
          stay,
          Math.max(moscowMidnight(week), VOICE_COVERAGE_START),
          Math.min(moscowMidnight(week + 7), asOf)
        )
      ) {
        addEffect(groups, date, 'voice');
      }
    }

    const { person } = stay;
    const before = person === null ? null : personHistory(person);
    acceptedStays.push(stay);
    if (person === null || !before || stay.kind === 'meet') continue;
    const after = personHistory(person);
    const dates = voiceActivityDays(stay);
    const firstActivity = dates[0];
    const lastActivity = dates.at(-1);
    if (firstActivity !== undefined && lastActivity !== undefined) {
      for (let day = firstActivity; day <= lastActivity + 29; day++) {
        const date = calendarDate(day);
        if (!frozen.days.has(date)) continue;
        const changed = meaningfulWindows
          .filter(
            ([, length]) =>
              meaningfulWindow(before.activity, day, length).actions.voice?.people !==
              meaningfulWindow(after.activity, day, length).actions.voice?.people
          )
          .map(([window]) => window);
        if (changed.length) addEffect(days, date, 'voice', changed);
      }
    }
    countCohorts(person, 'voice', before, after);
  }

  for (const mark of processSocket ? marks.filter((row) => row.late) : []) {
    const before = personHistory(mark.person);
    acceptedMarks.push(mark);
    const after = personHistory(mark.person);
    if (mark.day >= FIRST_DAY) {
      for (let day = mark.day; day < mark.day + 30; day++) {
        const date = calendarDate(day);
        if (!frozen.connected.has(date)) continue;
        const changed = connectedWindows
          .filter(
            ([, length]) =>
              connectedWindow(before.connectedByDay, day, length) !== connectedWindow(after.connectedByDay, day, length)
          )
          .map(([window]) => window);
        if (changed.length) addEffect(connected, date, 'socket', changed);
      }
    }
    countCohorts(mark.person, 'socket', before, after);
  }
  return { groups, days, connected, cohorts };
}
