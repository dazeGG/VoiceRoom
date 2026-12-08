import { sql } from 'kysely';
import { OFFICIAL_ACCOUNT_ID } from '@voiceroom/shared/official-account';
import type { Database, DatabaseTransaction } from '../../platform/db/kysely.ts';
import { lockKeys, lockXact } from '../../platform/db/locks.ts';
import { clearLateActivityDays } from '../account/activity.repository.ts';
import { confirmedAcceptance } from '../messaging/call-history.repository.ts';
import { classifyHistoryRoom } from '../rooms/room-classification.policy.ts';
import { clearLateVoiceSessions, eraseGuestVoiceSessions } from '../rooms/voice-session.repository.ts';
import { inviteKind } from '../social/social-records.ts';
import { eraseGuestConversion } from './metrics-conversion.repository.ts';
import { eraseGuestMessages } from './metrics-guest-message.repository.ts';
import { identityResolver, WEAK_LINK_WINDOW_MS } from './metrics-conversion.policy.ts';
import { liveGroups } from './live-groups.policy.ts';
import { lateHistoryEffects, type LateCounts } from './metrics-late.policy.ts';
import { materializeQuality } from './metrics-quality.repository.ts';
import {
  collectHistory,
  connectedWindow,
  meaningfulWindow,
  milestoneRows,
  personKey,
  retained,
  retentionCohorts,
  voiceActivityDays,
  type ActivityEvent,
  type PersonNamespace
} from './metrics-activity.policy.ts';
import {
  DAY_MS,
  FIRST_DAY,
  FIRST_WEEK,
  FREEZE_GRACE_DAYS,
  METRICS_DEFINITION,
  METRICS_TIMEZONE,
  VOICE_COVERAGE_START,
  calendarDate,
  calendarDay,
  metricsCoverage,
  moscowDay,
  moscowMidnight,
  moscowWeek
} from './metrics-calendar.policy.ts';

export type HistoryCutoffs = { asOf: Date; voiceBefore?: Date; activityBefore?: string };
type InputWindow = { from: Date; through: Date };
type ReportInputs = {
  activity: InputWindow | null;
  connected: InputWindow | null;
  voice: InputWindow | null;
  cohorts: InputWindow | null;
};

const META = { definition_version: METRICS_DEFINITION, timezone: METRICS_TIMEZONE };

export function readHistoryGuard(db: Database) {
  return db
    .selectFrom('metrics_history_guard')
    .selectAll()
    .select(sql<string | null>`to_char(activity_before, 'YYYY-MM-DD')`.as('activity_day'))
    .where('singleton', '=', true)
    .executeTakeFirst();
}

export function qualityCutoff({ voiceBefore, activityBefore }: HistoryCutoffs) {
  const cutoff = Math.max(
    voiceBefore ? +voiceBefore : -Infinity,
    activityBefore ? moscowMidnight(calendarDay(activityBefore)) : -Infinity
  );
  return Number.isFinite(cutoff) ? new Date(cutoff) : null;
}

export function eraseGuestMetrics(db: Database, guestId: string) {
  const id = guestId.toLowerCase();
  return db.transaction().execute(async (trx) => {
    await lockXact(trx, lockKeys.metricsHistory);
    await lockXact(trx, lockKeys.metricsGuestClaim(id));
    await lockXact(trx, lockKeys.metricsGuest(id));
    await sql`LOCK TABLE voice_sessions IN SHARE ROW EXCLUSIVE MODE`.execute(trx);
    // The table lock orders erasure with stay inserts, including writes by the previous API.
    await trx
      .insertInto('metrics_guest_erasures')
      .values({ guest_hash: sql<Buffer>`sha256(convert_to(${id}, 'UTF8'))`, erased_at: sql<Date>`clock_timestamp()` })
      .onConflict((conflict) => conflict.column('guest_hash').doUpdateSet({ erased_at: sql`excluded.erased_at` }))
      .execute();
    await eraseGuestConversion(trx, id);
    await eraseGuestMessages(trx, id);
    const stays = await eraseGuestVoiceSessions(trx, id);
    const milestone = await trx
      .deleteFrom('metrics_person_milestones')
      .where('namespace', '=', 'guest')
      .where('person_id', '=', id)
      .executeTakeFirst();
    return { stays, milestones: Number(milestone.numDeletedRows) };
  });
}

export async function readHistory(
  db: Database,
  asOf: Date,
  {
    detailFrom,
    report,
    person
  }: {
    detailFrom?: Date;
    report?: ReportInputs;
    person?: { namespace: PersonNamespace; id: string };
  } = {}
) {
  const actionFrom = detailFrom ?? report?.activity?.from;
  const recentFrom = actionFrom ?? new Date(VOICE_COVERAGE_START);
  const through = report?.activity?.through ?? new Date(+asOf + 1);
  const connected = report?.connected;
  const voice = report?.voice;
  const cohorts = report?.cohorts;
  const readActions = !report || report.activity !== null;
  const accountId = person?.namespace === 'account' ? person.id : null;
  const guestId = person?.namespace === 'guest' ? person.id : null;
  const callConnected = sql<number | null>`CASE WHEN jsonb_typeof(metadata#>'{call,firstConnectedAt}') = 'number'
                            THEN (metadata#>>'{call,firstConnectedAt}')::double precision END`;
  const [marks, sessions, direct, messages, guestMessages, roomReactions, directReactions, rooms, prior, creators] =
    await Promise.all([
      person || connected === null
        ? []
        : db
            .selectFrom('user_activity_days')
            .select(['user_id', 'metrics_late', sql<string>`to_char(day, 'YYYY-MM-DD')`.as('day')])
            .where('day', '<=', sql<Date>`${calendarDate(moscowDay(asOf.getTime()))}::date`)
            .$call((query) =>
              connected
                ? query
                    .where('day', '>=', sql<Date>`${calendarDate(moscowDay(+connected.from))}::date`)
                    .where('day', '<', sql<Date>`${calendarDate(moscowDay(+connected.through))}::date`)
                : query
            )
            .execute(),
      voice === null
        ? []
        : db
            .selectFrom('voice_sessions as stay')
            .leftJoin('rooms as room', 'room.id', 'stay.room_id')
            .select([
              'stay.metrics_late',
              'stay.id',
              'stay.room_id',
              'stay.user_id',
              'stay.guest_id',
              'stay.joined_at',
              'stay.metrics_admitted_at',
              'stay.metrics_left_at',
              'stay.left_at',
              'stay.metrics_room_kind',
              'stay.room_kind',
              'room.kind',
              'room.is_static'
            ])
            .where('stay.left_at', '<=', asOf)
            .$if(detailFrom !== undefined, (query) => query.where('stay.joined_at', '>=', recentFrom))
            .$call((query) =>
              voice ? query.where('stay.left_at', '>=', voice.from).where('stay.joined_at', '<', voice.through) : query
            )
            .$call((query) => (accountId === null ? query : query.where('stay.user_id', '=', accountId)))
            .$call((query) =>
              guestId === null ? query : query.where('stay.user_id', 'is', null).where('stay.guest_id', '=', guestId)
            )
            .where((eb) =>
              eb.or([eb('stay.metrics_admission_tracked', '=', false), eb('stay.metrics_admitted_at', 'is not', null)])
            )
            .execute(),
      guestId || !readActions
        ? []
        : db
            .selectFrom('direct_messages')
            .select([
              'sender_id',
              'recipient_id',
              'created_at',
              inviteKind.as('kind'),
              sql<boolean>`metadata ? 'callAcceptance'`.as('acceptance_tracked'),
              sql<string | null>`metadata#>>'{callAcceptance,side}'`.as('accepted_side'),
              confirmedAcceptance.as('accepted_at'),
              callConnected.as('connected_at')
            ])
            .where('direct_messages.created_at', '<=', asOf)
            .where('direct_messages.created_at', '<', through)
            .$call((query) =>
              accountId === null
                ? query
                : query.where((eb) => eb.or([eb('sender_id', '=', accountId), eb('recipient_id', '=', accountId)]))
            )
            .$if(actionFrom !== undefined, (query) =>
              query.where((eb) =>
                eb.or([
                  eb('created_at', '>=', recentFrom),
                  eb.and([eb(confirmedAcceptance, '>=', +recentFrom), eb(confirmedAcceptance, '<', +through)]),
                  eb.and([eb(callConnected, '>=', +recentFrom), eb(callConnected, '<', +through)])
                ])
              )
            )
            .execute(),
      guestId || !readActions
        ? []
        : db
            .selectFrom('room_messages')
            .select(['author_user_id', 'created_at'])
            .where('author_user_id', 'is not', null)
            .where('created_at', '<=', asOf)
            .where('created_at', '<', through)
            .$call((query) => (accountId === null ? query : query.where('author_user_id', '=', accountId)))
            .$if(actionFrom !== undefined, (query) => query.where('created_at', '>=', recentFrom))
            .execute(),
      accountId || !readActions
        ? []
        : db
            .selectFrom('metrics_guest_messages')
            .select(['guest_id', 'at'])
            .where('at', '<=', asOf)
            .where('at', '<', through)
            .$if(actionFrom !== undefined, (query) => query.where('at', '>=', recentFrom))
            .$call((query) => (guestId === null ? query : query.where('guest_id', '=', guestId)))
            .execute(),
      guestId || !readActions
        ? []
        : db
            .selectFrom('room_message_reactions')
            .select(['user_id', 'created_at'])
            .where('created_at', '<=', asOf)
            .where('created_at', '<', through)
            .$call((query) => (accountId === null ? query : query.where('user_id', '=', accountId)))
            .$if(actionFrom !== undefined, (query) => query.where('created_at', '>=', recentFrom))
            .execute(),
      guestId || !readActions
        ? []
        : db
            .selectFrom('direct_message_reactions')
            .select(['user_id', 'created_at'])
            .where('created_at', '<=', asOf)
            .where('created_at', '<', through)
            .$call((query) => (accountId === null ? query : query.where('user_id', '=', accountId)))
            .$if(actionFrom !== undefined, (query) => query.where('created_at', '>=', recentFrom))
            .execute(),
      guestId || !readActions
        ? []
        : db
            .selectFrom('rooms')
            .innerJoin('room_memberships as member', (join) =>
              join
                .onRef('member.room_id', '=', 'rooms.id')
                .onRef('member.user_id', '=', 'rooms.owner_id')
                .onRef('member.created_at', '=', 'rooms.created_at')
                .on('member.role', '=', 'owner')
            )
            .select(['member.user_id', 'rooms.created_at'])
            .where('rooms.is_static', '=', true)
            .where('rooms.kind', 'in', ['main', 'widget'])
            .where('rooms.created_at', '<=', asOf)
            .where('rooms.created_at', '<', through)
            .$call((query) => (accountId === null ? query : query.where('member.user_id', '=', accountId)))
            .$if(actionFrom !== undefined, (query) => query.where('rooms.created_at', '>=', recentFrom))
            .execute(),
      person || cohorts === null
        ? []
        : db
            .selectFrom('metrics_person_milestones')
            .select(['namespace', 'person_id', 'first_seen_at'])
            .where('first_seen_at', '<=', asOf)
            .$call((query) =>
              cohorts
                ? query.where('first_seen_at', '>=', cohorts.from).where('first_seen_at', '<', cohorts.through)
                : query
            )
            .execute(),
      !readActions
        ? []
        : db
            .selectFrom('metrics_room_creators')
            .selectAll()
            .where('at', '<=', asOf)
            .where('at', '<', through)
            .$if(actionFrom !== undefined, (query) => query.where('at', '>=', recentFrom))
            .$call((query) =>
              person ? query.where('namespace', '=', person.namespace).where('person_id', '=', person.id) : query
            )
            .execute()
    ]);

  const accountIds = new Set(
    [
      ...sessions.map((row) => row.user_id),
      ...marks.map((row) => row.user_id),
      ...direct.flatMap((row) => [row.sender_id, row.recipient_id]),
      ...messages.map((row) => row.author_user_id),
      ...[...roomReactions, ...directReactions, ...rooms].map((row) => row.user_id),
      ...[...prior, ...creators].filter((row) => row.namespace === 'account').map((row) => row.person_id)
    ].filter((id) => id !== null)
  );
  const guestIds = new Set(
    [
      ...sessions.map((row) => row.guest_id),
      ...guestMessages.map((row) => row.guest_id),
      ...[...prior, ...creators].filter((row) => row.namespace === 'guest').map((row) => row.person_id)
    ].filter((id) => id !== null)
  );
  const [accounts, strong, weak] = await Promise.all([
    guestId || (report && !accountIds.size)
      ? []
      : db
          .selectFrom('users')
          .select(['id', 'created_at'])
          .where('id', '!=', OFFICIAL_ACCOUNT_ID)
          .where('deleted_at', 'is', null)
          .where('created_at', '<=', asOf)
          .$call((query) => (accountId === null ? query : query.where('id', '=', accountId)))
          // Current activity can belong to an account registered before the report.
          .$if(report !== undefined, (query) =>
            query.where('id', 'in', [...accountIds]).where('created_at', '>=', new Date(0))
          )
          .execute(),
    person || (report && !guestIds.size)
      ? []
      : db
          .selectFrom('metrics_strong_links')
          .select(['guest_id', 'account_id', 'at'])
          .where('at', '<=', asOf)
          .$if(report !== undefined, (query) =>
            query.where('guest_id', 'in', [...guestIds]).where('at', '>=', new Date(VOICE_COVERAGE_START))
          )
          .execute(),
    person || (report && !guestIds.size)
      ? []
      : db
          .selectFrom('metrics_weak_links')
          .selectAll()
          .where('at', '<=', asOf)
          .where('at', '>', new Date(asOf.getTime() - WEAK_LINK_WINDOW_MS))
          .$if(report !== undefined, (query) => query.where('guest_id', 'in', [...guestIds]))
          .execute()
  ]);

  const mapLinks = (rows: typeof strong) =>
    rows.map((row) => ({
      guest: row.guest_id,
      account: row.account_id,
      at: row.at.getTime()
    }));
  const resolveStrong = identityResolver(mapLinks(strong), [], asOf.getTime());
  const resolveDistinct = identityResolver(mapLinks(strong), mapLinks(weak), asOf.getTime());
  const registered = new Map(accounts.map((account) => [account.id, account.created_at.getTime()]));
  const stays = sessions.map((row) => ({
    id: row.id,
    late: row.metrics_late,
    room: row.room_id,
    kind:
      classifyHistoryRoom(row.metrics_room_kind, null) ??
      classifyHistoryRoom(row.kind, row.is_static) ??
      classifyHistoryRoom(row.room_kind, null),
    person:
      row.user_id !== null
        ? registered.has(row.user_id)
          ? personKey('account', row.user_id)
          : null
        : row.guest_id
          ? personKey('guest', row.guest_id)
          : null,
    joined: (row.metrics_admitted_at ?? row.joined_at).getTime(),
    scrubJoined: row.joined_at.getTime(),
    left: (row.metrics_left_at ?? row.left_at).getTime(),
    closed: row.left_at.getTime(),
    hadRoom: row.room_id !== null,
    hadAccount: row.user_id !== null,
    hadGuest: row.guest_id !== null
  }));
  const actions: ActivityEvent[] = [];
  const legacyCallDays = new Set<number>();
  const preciseCallDays = new Set<number>();
  function addAction(user: string | null, at: number, action: ActivityEvent['action']) {
    if (
      user !== null &&
      registered.has(user) &&
      at <= asOf.getTime() &&
      at < +through &&
      (!actionFrom || at >= actionFrom.getTime())
    ) {
      actions.push({ person: personKey('account', user), at, action });
    }
  }
  for (const row of direct) {
    if (row.kind === 'voice-call') {
      const placed = row.created_at.getTime();
      addAction(row.sender_id, placed, 'call_placed');
      if (row.acceptance_tracked) {
        preciseCallDays.add(moscowDay(placed));
        if (row.accepted_at !== null && row.accepted_at >= placed) {
          preciseCallDays.add(moscowDay(row.accepted_at));
          const answeredBy = row.accepted_side === 'caller' ? row.sender_id : row.recipient_id;
          addAction(answeredBy, row.accepted_at, 'call_answered');
        }
      } else {
        legacyCallDays.add(moscowDay(placed));
        if (row.connected_at !== null && row.connected_at >= placed) {
          legacyCallDays.add(moscowDay(row.connected_at));
          addAction(row.recipient_id, row.connected_at, 'call_answered');
        }
      }
    } else if (row.kind !== 'room-invite') addAction(row.sender_id, row.created_at.getTime(), 'message');
  }
  for (const row of messages) addAction(row.author_user_id, row.created_at.getTime(), 'message');
  for (const row of guestMessages) {
    actions.push({ person: personKey('guest', row.guest_id), at: row.at.getTime(), action: 'message' });
  }
  for (const row of [...roomReactions, ...directReactions])
    addAction(row.user_id, row.created_at.getTime(), 'reaction');
  const capturedCreations = new Set<string>();
  for (const row of creators) {
    if (row.namespace === 'account' && row.person_id && registered.has(row.person_id)) {
      addAction(row.person_id, row.at.getTime(), 'room_created');
      capturedCreations.add(`${row.person_id}:${row.at.getTime()}`);
    } else if (row.namespace === 'guest' && row.person_id) {
      actions.push({ person: personKey('guest', row.person_id), at: row.at.getTime(), action: 'room_created' });
    }
  }
  for (const row of rooms) {
    if (!capturedCreations.has(`${row.user_id}:${row.created_at.getTime()}`)) {
      addAction(row.user_id, row.created_at.getTime(), 'room_created');
    }
  }

  const registrations = accounts.map((row) => ({ person: personKey('account', row.id), at: row.created_at.getTime() }));
  const connectedDays = marks
    .filter((row) => registered.has(row.user_id))
    .map((row) => ({ person: personKey('account', row.user_id), day: calendarDay(row.day), late: row.metrics_late }));
  const history = collectHistory(registrations, connectedDays, stays, actions);
  // Live activity in a truncated window cannot establish a person's first sighting.
  const firstSeen = report
    ? new Map<string, number>()
    : new Map(Array.from(history.milestones, ([person, value]) => [person, value.first]));
  const previousFirstSeen = new Map<string, number>();
  for (const row of prior) {
    if (row.namespace === 'account' && !registered.has(row.person_id)) continue;
    const key = personKey(row.namespace === 'account' ? 'account' : 'guest', row.person_id);
    previousFirstSeen.set(key, row.first_seen_at.getTime());
    firstSeen.set(key, Math.min(firstSeen.get(key) ?? Infinity, row.first_seen_at.getTime()));
  }
  const cohortFirstSeen = new Map<string, number>();
  for (const [actor, first] of firstSeen) {
    const person = resolveStrong(actor);
    cohortFirstSeen.set(person, Math.min(first, cohortFirstSeen.get(person) ?? Infinity));
  }
  const cohortActivity = collectHistory(
    registrations,
    connectedDays,
    stays.map((stay) => ({ ...stay, person: stay.person && resolveStrong(stay.person) })),
    actions.map((action) => ({ ...action, person: resolveStrong(action.person) }))
  ).activity;
  return {
    ...history,
    cohortActivity,
    resolveStrong,
    resolveDistinct,
    stays,
    marks,
    registrations,
    connected: connectedDays,
    actions,
    previousFirstSeen,
    legacyCallDays,
    preciseCallDays,
    cohorts: retentionCohorts(cohortFirstSeen)
  };
}

export function range(from: number, through: number, step = 1): number[] {
  return Array.from({ length: Math.floor((through - from) / step) + 1 }, (_, index) => from + index * step);
}

type History = Awaited<ReturnType<typeof readHistory>>;

export function weeklyRow(history: History, week: number, asOf: Date, until = moscowMidnight(week + 7)) {
  const from = moscowMidnight(week);
  const through = until;
  const totals = liveGroups(
    history.stays,
    Math.max(from, VOICE_COVERAGE_START),
    Math.min(through, asOf.getTime()),
    history.resolveDistinct
  );
  return {
    ...META,
    week: calendarDate(week),
    as_of: asOf,
    coverage: metricsCoverage(from, through, VOICE_COVERAGE_START, asOf.getTime()),
    room_count: totals.rooms,
    people_count: totals.people,
    overlap_seconds: totals.overlapSeconds,
    room_kinds: totals.roomKinds,
    unknown_person_stays: totals.unknownPersonStays,
    unknown_person_seconds: totals.unknownPersonSeconds
  };
}

function meaningfulCoverage(history: History, from: number, through: number, now: number) {
  const start = moscowMidnight(from);
  const coverage = metricsCoverage(start, moscowMidnight(through), VOICE_COVERAGE_START, now);
  const days = range(from, through - 1);
  const callCoverage = days.some((day) => history.legacyCallDays.has(day))
    ? 'approximate'
    : days.some((day) => history.preciseCallDays.has(day))
      ? 'precise'
      : 'surviving_records';
  return {
    ...coverage,
    partial: true,
    sources: {
      voice: coverage.partial ? 'partial' : 'full',
      messages: 'surviving_records',
      reactions: 'surviving_records',
      calls: callCoverage,
      room_creations: 'surviving_records'
    }
  };
}

export function meaningfulRow(history: History, day: number, asOf: Date) {
  const coverage = (from: number) => meaningfulCoverage(history, from, day + 1, asOf.getTime());
  const daily = meaningfulWindow(history.activity, day, 1, history.resolveDistinct);
  const weekly = meaningfulWindow(history.activity, day, 7, history.resolveDistinct);
  const monthly = meaningfulWindow(history.activity, day, 30, history.resolveDistinct);
  return {
    ...META,
    day: calendarDate(day),
    as_of: asOf,
    coverage: { partial: true, dau: coverage(day), wau: coverage(day - 6), mau: coverage(day - 29) },
    dau: daily.people,
    wau: weekly.people,
    mau: monthly.people,
    account_dau: daily.accounts,
    account_wau: weekly.accounts,
    account_mau: monthly.accounts,
    actions: { dau: daily.actions, wau: weekly.actions, mau: monthly.actions }
  };
}

export function connectedRow(history: History, day: number, asOf: Date) {
  const coverage = (from: number) =>
    metricsCoverage(moscowMidnight(from), moscowMidnight(day + 1), moscowMidnight(FIRST_DAY), asOf.getTime());
  return {
    ...META,
    day: calendarDate(day),
    as_of: asOf,
    coverage: { wau: coverage(day - 6), mau: coverage(day - 29) },
    wau: connectedWindow(history.connectedByDay, day, 7),
    mau: connectedWindow(history.connectedByDay, day, 30)
  };
}

export function retentionRow(history: History, week: number, asOf: Date) {
  const people = history.cohorts.get(week) ?? new Set<string>();
  const coverage = (from: number, through: number) => meaningfulCoverage(history, from, through, asOf.getTime());
  const cohortCoverage = coverage(week, week + 7);
  const returning = (from: number) =>
    cohortCoverage.observedFrom === null || coverage(from, from + 7).observedFrom === null
      ? null
      : retained(people, history.cohortActivity, from, moscowDay(asOf.getTime()));
  return {
    ...META,
    week: calendarDate(week),
    as_of: asOf,
    coverage: {
      ...cohortCoverage,
      w1: coverage(week + 7, week + 14),
      w2: coverage(week + 14, week + 21),
      w4: coverage(week + 28, week + 35)
    },
    cohort_size: people.size,
    w1: returning(week + 7),
    w2: returning(week + 14),
    w4: returning(week + 28)
  };
}

async function planHistory(db: Database, cutoffs: HistoryCutoffs, preview: boolean) {
  const { asOf, voiceBefore, activityBefore } = cutoffs;
  const [history, weekly, meaningful, connected, retention, eligible] = await Promise.all([
    readHistory(db, asOf),
    db
      .selectFrom('metrics_live_group_weeks')
      .selectAll()
      .select(sql<string>`to_char(week, 'YYYY-MM-DD')`.as('date'))
      .where('definition_version', '=', METRICS_DEFINITION)
      .orderBy('week')
      .execute(),
    db
      .selectFrom('metrics_meaningful_days')
      .select(sql<string>`to_char(day, 'YYYY-MM-DD')`.as('date'))
      .where('definition_version', '=', METRICS_DEFINITION)
      .execute(),
    db
      .selectFrom('metrics_connected_days')
      .select(sql<string>`to_char(day, 'YYYY-MM-DD')`.as('date'))
      .where('definition_version', '=', METRICS_DEFINITION)
      .execute(),
    db
      .selectFrom('metrics_retention_weeks')
      .select(sql<string>`to_char(week, 'YYYY-MM-DD')`.as('date'))
      .where('definition_version', '=', METRICS_DEFINITION)
      .execute(),
    voiceScrubCandidates(db, cutoffs)
      .where(sql<boolean>`metrics_voice_scrub_completed(to_jsonb(voice_sessions), ${asOf})`)
      .execute()
  ]);

  const now = asOf.getTime();
  const today = moscowDay(now);
  const closedThrough = moscowDay(now - FREEZE_GRACE_DAYS * DAY_MS);
  const voice = voiceBefore?.getTime() ?? -Infinity;
  const socket = activityBefore === undefined ? -Infinity : moscowMidnight(calendarDay(activityBefore));
  const scrubThrough = Math.max(voice, socket);
  const scrubDay = moscowDay(scrubThrough - 1);
  const groupWeeks = new Set(range(FIRST_WEEK, Math.min(scrubDay, closedThrough - 7), 7));
  const activityDays = new Set(range(FIRST_DAY, Math.min(closedThrough - 1, scrubDay + 29)));
  const scrubbedStays = new Set(eligible.map((row) => row.id));
  for (const stay of history.stays) {
    if (!scrubbedStays.has(stay.id) || stay.kind === 'meet') continue;
    const roomIsScrubbed = stay.hadRoom && stay.scrubJoined < voice;
    const accountIsScrubbed = stay.hadAccount && stay.scrubJoined < socket;
    if (stay.kind !== 'call' && stay.hadRoom && (roomIsScrubbed || accountIsScrubbed)) {
      const start = Math.max(FIRST_WEEK, moscowWeek(moscowDay(stay.joined)));
      const end = moscowWeek(moscowDay(Math.max(stay.left - 1, stay.joined)));
      for (const week of range(start, Math.min(end, closedThrough - 7), 7)) groupWeeks.add(week);
    }
    const dates = voiceActivityDays(stay);
    if ((accountIsScrubbed || (roomIsScrubbed && stay.hadGuest)) && dates) {
      for (const day of range(dates.first, Math.min(dates.last + 29, closedThrough - 1))) activityDays.add(day);
    }
  }

  const frozenWeeks = new Set(weekly.map((row) => row.date));
  const groups = [...groupWeeks]
    .sort((a, b) => a - b)
    .filter((week) => !frozenWeeks.has(calendarDate(week)))
    .map((week) => weeklyRow(history, week, asOf));

  const frozenDays = new Set(meaningful.map((row) => row.date));
  const days = [...activityDays]
    .sort((a, b) => a - b)
    .filter((day) => !frozenDays.has(calendarDate(day)))
    .map((day) => meaningfulRow(history, day, asOf));

  const frozenConnected = new Set(connected.map((row) => row.date));
  const connectedDays = range(FIRST_DAY, Math.min(closedThrough - 1, moscowDay(socket - 1) + 29))
    .filter((day) => !frozenConnected.has(calendarDate(day)))
    .map((day) => connectedRow(history, day, asOf));

  const frozenCohorts = new Set(retention.map((row) => row.date));
  const cohorts = range(FIRST_WEEK, Math.min(scrubDay, closedThrough - 35), 7)
    .filter((week) => !frozenCohorts.has(calendarDate(week)))
    .map((week) => retentionRow(history, week, asOf));

  const weeklyTotals = preview
    ? [
        ...weekly.map(({ date, ...row }) => ({ ...row, week: date, frozen: true })),
        ...range(FIRST_WEEK, today, 7)
          .filter((week) => !frozenWeeks.has(calendarDate(week)))
          .map((week) => ({ ...weeklyRow(history, week, asOf), frozen: false }))
      ].sort((a, b) => a.week.localeCompare(b.week))
    : [];
  const late = lateHistoryEffects({
    registrations: history.registrations,
    marks: history.connected,
    stays: history.stays,
    actions: history.actions,
    previousFirstSeen: history.previousFirstSeen,
    frozen: { groups: frozenWeeks, days: frozenDays, connected: frozenConnected, cohorts: frozenCohorts },
    asOf: now,
    processVoice: !preview,
    processSocket: !preview
  });

  return {
    milestones: milestoneRows(history.milestones),
    groups,
    days,
    connectedDays,
    cohorts,
    weeklyTotals,
    late
  };
}

export async function previewHistory(db: Database, cutoffs: HistoryCutoffs) {
  const { milestones, groups, days, connectedDays, cohorts, weeklyTotals } = await planHistory(db, cutoffs, true);
  const deferredStays = await voiceScrubCandidates(db, cutoffs)
    .where((eb) => eb.not(sql<boolean>`metrics_voice_scrub_completed(to_jsonb(voice_sessions), ${cutoffs.asOf})`))
    .execute();
  return {
    scrub: { canProceed: true, reason: null, ...(deferredStays.length ? { deferredStays: deferredStays.length } : {}) },
    groups,
    days,
    connectedDays,
    cohorts,
    weeklyTotals,
    milestoneCount: milestones.length
  };
}

function voiceScrubCandidates(db: Database, { voiceBefore, activityBefore }: HistoryCutoffs) {
  return db
    .selectFrom('voice_sessions')
    .select('id')
    .where((eb) =>
      eb.or([
        ...(voiceBefore ? [eb.and([eb('room_id', 'is not', null), eb('joined_at', '<', voiceBefore)])] : []),
        ...(activityBefore
          ? [
              eb.and([
                eb('joined_at', '<', sql<Date>`(${activityBefore}::date)::timestamp AT TIME ZONE 'Europe/Moscow'`),
                eb.or([
                  eb('user_id', 'is not', null),
                  eb('client', 'is not', null),
                  eb('os', 'is not', null),
                  eb('browser', 'is not', null),
                  eb('desktop_version', 'is not', null)
                ])
              ])
            ]
          : [])
      ])
    );
}

export async function historyInputsChanged(db: Database, cutoffs: HistoryCutoffs, previous: Date) {
  const day = calendarDate(moscowDay(+cutoffs.asOf));
  const changed = await db
    .selectNoFrom((eb) =>
      eb
        .or([
          eb.exists(
            db
              .selectFrom('voice_sessions')
              .select('id')
              .where('metrics_late', '=', true)
              .where('left_at', '<=', cutoffs.asOf)
          ),
          eb.exists(
            db
              .selectFrom('user_activity_days')
              .select('day')
              .where('metrics_late', '=', true)
              .where('day', '<=', sql<Date>`${day}::date`)
          ),
          eb.exists(
            voiceScrubCandidates(db, cutoffs)
              .where(sql<boolean>`metrics_voice_scrub_completed(to_jsonb(voice_sessions), ${cutoffs.asOf})
          AND NOT metrics_voice_scrub_completed(to_jsonb(voice_sessions), ${previous})`)
          ),
          eb.exists(
            db.selectFrom('user_activity_days').select('day')
              .where(sql<boolean>`day < ${cutoffs.activityBefore ?? null}::date
          AND day + 30 > ((${previous}::timestamptz - INTERVAL '168 hours') AT TIME ZONE 'Europe/Moscow')::date
          AND day + 30 <= ((${cutoffs.asOf}::timestamptz - INTERVAL '168 hours') AT TIME ZONE 'Europe/Moscow')::date`)
          )
        ])
        .as('pending')
    )
    .executeTakeFirstOrThrow();
  return changed.pending;
}

export async function voiceCutoffHasNewInputs(db: Database, voiceBefore: Date, previous: Date, asOf: Date) {
  const { pending } = await db
    .selectNoFrom((eb) =>
      eb
        .or([
          eb.exists(
            voiceScrubCandidates(db, { voiceBefore, asOf })
              .where('joined_at', '>=', previous)
              .where(sql<boolean>`metrics_voice_scrub_completed(to_jsonb(voice_sessions), ${asOf})`)
          ),
          eb.exists(
            db
              .selectFrom('metrics_guest_messages')
              .select('message_id')
              .where('at', '>=', previous)
              .where('at', '<', voiceBefore)
          ),
          eb.exists(
            db
              .selectFrom('direct_messages')
              .select('id')
              .where(confirmedAcceptance, '>=', +previous)
              .where(confirmedAcceptance, '<', +voiceBefore)
          )
        ])
        .as('pending')
    )
    .executeTakeFirstOrThrow();
  return pending;
}

async function recordLateCounts(
  db: Database,
  table: 'metrics_live_group_weeks' | 'metrics_meaningful_days' | 'metrics_connected_days' | 'metrics_retention_weeks',
  period: 'day' | 'week',
  counts: LateCounts
) {
  if (!counts.size) return;
  await sql`
    UPDATE ${sql.table(table)} AS frozen
    SET coverage = coverage || jsonb_build_object(
      'partial', true,
      'late_records', coalesce((coverage->>'late_records')::integer, 0) + (input.effect->>'count')::integer,
      'sources', coalesce(coverage->'sources', '{}'::jsonb) || (input.effect->'sources')
    ) || coalesce((
      SELECT jsonb_object_agg(window_input.name, (coverage->window_input.name) || jsonb_build_object(
        'partial', true, 'sources', coalesce(coverage->window_input.name->'sources', '{}'::jsonb) || window_input.sources
      ))
      FROM jsonb_each(input.effect->'windows') AS window_input(name, sources)
    ), '{}'::jsonb)
    FROM jsonb_each(${JSON.stringify(Object.fromEntries(counts))}::jsonb) AS input(date, effect)
    WHERE frozen.${sql.ref(period)} = input.date::date AND definition_version = ${METRICS_DEFINITION}
  `.execute(db);
}

export async function materializeHistory(db: DatabaseTransaction, cutoffs: HistoryCutoffs): Promise<void> {
  const plan = await planHistory(db, cutoffs, false);
  const qualityBefore = qualityCutoff(cutoffs);
  if (qualityBefore) {
    await materializeQuality(db, qualityBefore, cutoffs, await readHistoryGuard(db));
  }
  await recordLateCounts(db, 'metrics_live_group_weeks', 'week', plan.late.groups);
  await recordLateCounts(db, 'metrics_meaningful_days', 'day', plan.late.days);
  await recordLateCounts(db, 'metrics_connected_days', 'day', plan.late.connected);
  await recordLateCounts(db, 'metrics_retention_weeks', 'week', plan.late.cohorts);
  if (qualityBefore) await clearLateVoiceSessions(db, cutoffs.asOf);
  await clearLateActivityDays(db, calendarDate(moscowDay(+cutoffs.asOf)));
  for (let index = 0; index < plan.milestones.length; index += 1000) {
    await db
      .insertInto('metrics_person_milestones')
      .values(
        plan.milestones.slice(index, index + 1000).map((milestone) => ({
          ...milestone,
          account_first_voice_at: milestone.namespace === 'account' ? milestone.first_voice_at : null,
          account_first_seen_at: milestone.namespace === 'account' ? milestone.first_seen_at : null,
          account_last_seen_at: milestone.namespace === 'account' ? milestone.last_seen_at : null,
          account_source_from: milestone.namespace === 'account' ? milestone.source_from : null,
          account_source_through: milestone.namespace === 'account' ? milestone.source_through : null
        }))
      )
      .onConflict((conflict) =>
        conflict.columns(['namespace', 'person_id']).doUpdateSet({
          first_seen_at: sql`least(metrics_person_milestones.first_seen_at, excluded.first_seen_at)`,
          first_voice_at: sql`least(metrics_person_milestones.first_voice_at, excluded.first_voice_at)`,
          account_first_voice_at: sql`least(metrics_person_milestones.account_first_voice_at, excluded.account_first_voice_at)`,
          account_first_seen_at: sql`least(metrics_person_milestones.account_first_seen_at, excluded.account_first_seen_at)`,
          account_last_seen_at: sql`greatest(metrics_person_milestones.account_last_seen_at, excluded.account_last_seen_at)`,
          account_source_from: sql`least(metrics_person_milestones.account_source_from, excluded.account_source_from)`,
          account_source_through: sql`greatest(metrics_person_milestones.account_source_through, excluded.account_source_through)`,
          registered_at: sql`least(metrics_person_milestones.registered_at, excluded.registered_at)`,
          last_seen_at: sql`greatest(metrics_person_milestones.last_seen_at, excluded.last_seen_at)`,
          coverage_partial: sql`metrics_person_milestones.coverage_partial OR excluded.coverage_partial`,
          source_from: sql`least(metrics_person_milestones.source_from, excluded.source_from)`,
          source_through: sql`greatest(metrics_person_milestones.source_through, excluded.source_through)`
        }).where(sql<boolean>`excluded.first_seen_at < metrics_person_milestones.first_seen_at
        OR (excluded.first_voice_at IS NOT NULL AND
          (metrics_person_milestones.first_voice_at IS NULL OR excluded.first_voice_at < metrics_person_milestones.first_voice_at))
        OR (excluded.account_first_voice_at IS NOT NULL AND
          (metrics_person_milestones.account_first_voice_at IS NULL OR excluded.account_first_voice_at < metrics_person_milestones.account_first_voice_at))
        OR (excluded.registered_at IS NOT NULL AND
          (metrics_person_milestones.registered_at IS NULL OR excluded.registered_at < metrics_person_milestones.registered_at))
        OR excluded.last_seen_at > metrics_person_milestones.last_seen_at
        OR (excluded.coverage_partial AND NOT metrics_person_milestones.coverage_partial)
        OR excluded.source_from < metrics_person_milestones.source_from
        OR excluded.source_through > metrics_person_milestones.source_through
        OR excluded.account_first_seen_at < metrics_person_milestones.account_first_seen_at
        OR excluded.account_last_seen_at > metrics_person_milestones.account_last_seen_at
        OR excluded.account_source_from < metrics_person_milestones.account_source_from
        OR excluded.account_source_through > metrics_person_milestones.account_source_through`)
      )
      .execute();
  }
  await db
    .updateTable('metrics_person_milestones as account')
    .from('metrics_strong_links as link')
    .from('metrics_person_milestones as guest')
    .set({
      first_seen_at: sql`least(account.first_seen_at, guest.first_seen_at)`,
      first_voice_at: sql`least(account.first_voice_at, guest.first_voice_at)`,
      source_from: sql`least(account.source_from, guest.source_from)`
    })
    .where('account.namespace', '=', 'account')
    .whereRef('account.person_id', '=', 'link.account_id')
    .where('guest.namespace', '=', 'guest')
    .where('guest.person_id', '=', sql<string>`link.guest_id::text`)
    .where('link.at', '<=', cutoffs.asOf)
    .where((eb) =>
      eb.or([
        eb('guest.first_seen_at', '<', eb.ref('account.first_seen_at')),
        eb.and([
          eb('guest.first_voice_at', 'is not', null),
          eb.or([
            eb('account.first_voice_at', 'is', null),
            eb('guest.first_voice_at', '<', eb.ref('account.first_voice_at'))
          ])
        ])
      ])
    )
    .execute();
  if (plan.groups.length)
    await db
      .insertInto('metrics_live_group_weeks')
      .values(plan.groups)
      .onConflict((oc) => oc.doNothing())
      .execute();
  if (plan.days.length) {
    for (let index = 0; index < plan.days.length; index += 1000) {
      await db
        .insertInto('metrics_meaningful_days')
        .values(plan.days.slice(index, index + 1000))
        .onConflict((oc) => oc.doNothing())
        .execute();
    }
  }
  if (plan.connectedDays.length) {
    for (let index = 0; index < plan.connectedDays.length; index += 1000) {
      await db
        .insertInto('metrics_connected_days')
        .values(plan.connectedDays.slice(index, index + 1000))
        .onConflict((oc) => oc.doNothing())
        .execute();
    }
  }
  if (plan.cohorts.length)
    await db
      .insertInto('metrics_retention_weeks')
      .values(plan.cohorts)
      .onConflict((oc) => oc.doNothing())
      .execute();

  await db
    .insertInto('metrics_history_guard')
    .values({
      as_of: cutoffs.asOf,
      voice_before: cutoffs.voiceBefore ?? null,
      voice_as_of: cutoffs.voiceBefore ? cutoffs.asOf : null,
      activity_before: cutoffs.activityBefore ?? null,
      activity_as_of: cutoffs.activityBefore ? cutoffs.asOf : null,
      quality_before: qualityBefore
    })
    .onConflict((oc) =>
      oc.column('singleton').doUpdateSet({
        as_of: sql`greatest(metrics_history_guard.as_of, excluded.as_of)`,
        voice_as_of: sql`CASE WHEN excluded.voice_before >= coalesce(metrics_history_guard.voice_before, '-infinity')
            THEN greatest(metrics_history_guard.voice_as_of, excluded.voice_as_of)
            ELSE metrics_history_guard.voice_as_of END`,
        activity_as_of: sql`CASE WHEN excluded.activity_before >= coalesce(metrics_history_guard.activity_before, '-infinity')
            THEN greatest(metrics_history_guard.activity_as_of, excluded.activity_as_of)
            ELSE metrics_history_guard.activity_as_of END`,
        voice_before: sql`greatest(metrics_history_guard.voice_before, excluded.voice_before)`,
        activity_before: sql`greatest(metrics_history_guard.activity_before, excluded.activity_before)`,
        quality_before: sql`greatest(metrics_history_guard.quality_before, excluded.quality_before)`,
        voice_dirty: sql`metrics_history_guard.voice_dirty AND NOT (excluded.voice_before IS NOT NULL AND
          (metrics_history_guard.voice_before IS NULL OR excluded.voice_before >= metrics_history_guard.voice_before))`,
        activity_dirty: sql`metrics_history_guard.activity_dirty AND NOT (excluded.activity_before IS NOT NULL AND
          (metrics_history_guard.activity_before IS NULL OR excluded.activity_before >= metrics_history_guard.activity_before))`
      }).where(sql<boolean>`excluded.as_of > metrics_history_guard.as_of OR (excluded.voice_before IS NOT NULL AND
      (metrics_history_guard.voice_before IS NULL OR excluded.voice_before > metrics_history_guard.voice_before
          OR (excluded.voice_before = metrics_history_guard.voice_before AND
            (metrics_history_guard.voice_dirty OR metrics_history_guard.voice_as_of IS NULL
              OR excluded.voice_as_of > metrics_history_guard.voice_as_of))))
    OR (excluded.activity_before IS NOT NULL AND
      (metrics_history_guard.activity_before IS NULL OR excluded.activity_before > metrics_history_guard.activity_before
          OR (excluded.activity_before = metrics_history_guard.activity_before AND
            (metrics_history_guard.activity_dirty OR metrics_history_guard.activity_as_of IS NULL
              OR excluded.activity_as_of > metrics_history_guard.activity_as_of))))
    OR (excluded.quality_before IS NOT NULL AND
      (metrics_history_guard.quality_before IS NULL OR excluded.quality_before > metrics_history_guard.quality_before))`)
    )
    .execute();
}
