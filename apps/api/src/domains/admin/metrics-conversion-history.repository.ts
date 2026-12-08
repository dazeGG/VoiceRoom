import { sql } from 'kysely';
import { ENTRY_SOURCES, type EntrySource } from '@voiceroom/shared/contracts/metrics';
import type { Database, DatabaseTransaction } from '../../platform/db/kysely.ts';
import type { HistoryCutoffs } from './metrics-history.repository.ts';
import { personKey } from './metrics-activity.policy.ts';
import {
  calendarDate,
  calendarDay,
  DAY_MS,
  metricsCoverage,
  METRICS_TIMEZONE,
  moscowDay,
  moscowMidnight,
  moscowWeek,
  METRICS_DEFINITION,
  VOICE_COVERAGE_START
} from './metrics-calendar.policy.ts';
import { conversionTotals, conversionWeeks, ENTRY_WINDOW_MS, LINK_DELAY_MS } from './metrics-conversion.policy.ts';

export function readConversionCoverage(db: Database, asOf: Date, weeks?: { start: number; end: number }) {
  return db
    .selectFrom('metrics_conversion_coverage')
    .selectAll()
    .select(sql<string>`to_char(week, 'YYYY-MM-DD')`.as('date'))
    .where('first_at', '<=', asOf)
    .$call((query) =>
      weeks
        ? query
            .where('week', '>=', sql<Date>`${calendarDate(weeks.start)}::date`)
            .where('week', '<=', sql<Date>`${calendarDate(weeks.end)}::date`)
        : query
    )
    .execute();
}

type CaptureCoverage = Awaited<ReturnType<typeof readConversionCoverage>>[number];

export async function readConversion(
  db: Database,
  asOf: Date,
  weeks?: { start: number; end: number; coverage: CaptureCoverage[] }
) {
  const start = weeks ? moscowMidnight(weeks.start) : 0;
  const end = weeks ? moscowMidnight(weeks.end + 7) : +asOf;
  const from = new Date(start - ENTRY_WINDOW_MS - LINK_DELAY_MS);
  const through = new Date(end + ENTRY_WINDOW_MS);
  const [coverage, opens, attempts, stays, registrations, firstCapture] = await Promise.all([
    weeks?.coverage ?? readConversionCoverage(db, asOf),
    db
      .selectFrom('metrics_link_opens')
      .selectAll()
      .where('at', '<=', asOf)
      .where('starts_window', '=', true)
      .$if(weeks !== undefined, (query) => query.where('at', '>=', from).where('at', '<', new Date(end)))
      .execute(),
    db
      .selectFrom('metrics_voice_attempts')
      .selectAll()
      .where('at', '<=', asOf)
      .orderBy('at')
      .$if(weeks !== undefined, (query) => query.where('at', '>=', from).where('at', '<', through))
      .execute(),
    db
      .selectFrom('voice_sessions')
      .select([
        'id',
        'room_id',
        'guest_id',
        'user_id',
        'metrics_admitted_at',
        'joined_at',
        'left_at',
        'metrics_left_at'
      ])
      .where('metrics_admitted_at', 'is not', null)
      .where('room_id', 'is not', null)
      .where('left_at', '<=', asOf)
      .$if(weeks !== undefined, (query) => query.where('left_at', '>', from).where('joined_at', '<', through))
      .orderBy('metrics_admitted_at')
      .execute(),
    db
      .selectFrom('metrics_registration_sources')
      .selectAll()
      .where('at', '<=', asOf)
      .$if(weeks !== undefined, (query) => query.where('at', '>=', new Date(start)).where('at', '<', new Date(end)))
      .execute(),
    weeks &&
      db
        .selectFrom('metrics_conversion_coverage')
        .select('first_at')
        .where('week', '>=', sql<Date>`${calendarDate(moscowWeek(moscowDay(VOICE_COVERAGE_START)))}::date`)
        .where('week', '<=', sql<Date>`${calendarDate(weeks.end)}::date`)
        .where('first_at', '<=', asOf)
        .orderBy('week')
        .limit(1)
        .executeTakeFirst()
  ]);
  const roomIds = [...new Set(opens.map((row) => row.room_id))];
  const creators = await db
    .selectFrom('metrics_room_creators')
    .selectAll()
    .where('at', '<=', asOf)
    .$if(weeks !== undefined, (query) =>
      query
        .where('at', '>=', new Date(+asOf - CONVERSION_KEEP_MS))
        .where('at', '<', new Date(end))
        .where((eb) =>
          eb.or([eb('at', '>=', new Date(start)), ...(roomIds.length ? [eb('room_id', 'in', roomIds)] : [])])
        )
    )
    .execute();
  const guests = new Set([
    ...[...opens, ...attempts, ...creators].flatMap((row) =>
      row.namespace === 'guest' && row.person_id ? [row.person_id] : []
    ),
    ...stays.flatMap((row) => (row.guest_id ? [row.guest_id] : []))
  ]);
  const links = await db
    .selectFrom('metrics_strong_links')
    .selectAll()
    .where('at', '<=', asOf)
    .$if(weeks !== undefined, (query) =>
      query.where('at', '>=', new Date(VOICE_COVERAGE_START)).where((eb) =>
        eb.or([
          ...(guests.size ? [eb('guest_id', 'in', [...guests])] : []),
          ...(registrations.length
            ? [
                eb(
                  'account_id',
                  'in',
                  registrations.map((row) => row.account_id)
                )
              ]
            : [])
        ])
      )
    )
    .execute();
  const rowsByWeek = new Map(coverage.map((row) => [calendarDay(row.date), row]));
  const mapEvent = (row: (typeof attempts)[number]) => ({
    person: personKey(row.namespace === 'guest' ? 'guest' : 'account', row.person_id),
    room: row.room_id,
    at: row.at.getTime()
  });
  const totals = conversionWeeks(
    {
      opens: opens.map((row) => ({
        ...mapEvent(row),
        attemptFrom: row.attempt_from?.getTime() ?? row.at.getTime() - LINK_DELAY_MS
      })),
      attempts: attempts.map(mapEvent),
      stays: stays.flatMap((row) => {
        const person = row.user_id
          ? personKey('account', row.user_id)
          : row.guest_id
            ? personKey('guest', row.guest_id)
            : '';
        return row.room_id && row.metrics_admitted_at && person
          ? [
              {
                person,
                room: row.room_id,
                at: row.metrics_admitted_at.getTime(),
                left: (row.metrics_left_at ?? row.left_at).getTime()
              }
            ]
          : [];
      }),
      creators: creators.map((row) => ({
        person: row.person_id ? personKey(row.namespace === 'guest' ? 'guest' : 'account', row.person_id) : null,
        room: row.room_id,
        at: row.at.getTime()
      })),
      strong: links.map((row) => ({
        guest: row.guest_id,
        account: row.account_id,
        at: row.at.getTime(),
        funnelCreditFrozen: row.funnel_credit_frozen,
        roomCreditFrozen: row.room_credit_frozen
      })),
      registrations: registrations.map((row) => ({
        account: row.account_id,
        at: row.at.getTime(),
        source: ENTRY_SOURCES.find((source): source is EntrySource => source === row.source) ?? 'unknown'
      }))
    },
    asOf.getTime()
  );

  const observedFrom = Math.min(
    firstCapture?.first_at.getTime() ?? Infinity,
    ...coverage.map((row) => row.first_at.getTime()),
    ...creators.map((row) => row.at.getTime()),
    ...registrations.map((row) => row.at.getTime())
  );
  return { weeks: totals, rowsByWeek, observedFrom, stays, opens, attempts, creators, registrations };
}

type Conversion = Awaited<ReturnType<typeof readConversion>>;

export function conversionRow(conversion: Conversion | null, week: number, asOf: Date, freeze = false) {
  const start = moscowMidnight(week);
  const end = moscowMidnight(week + 7);
  const matureAt = end + ENTRY_WINDOW_MS;
  const now = asOf.getTime();
  const captured = conversion?.rowsByWeek.get(week);
  return {
    week: calendarDate(week),
    definition_version: METRICS_DEFINITION,
    timezone: METRICS_TIMEZONE,
    as_of: asOf,
    mature_at: new Date(matureAt),
    frozen_at: freeze ? asOf : null,
    coverage: {
      ...metricsCoverage(start, end, conversion?.observedFrom ?? Infinity, now),
      partial: true,
      provisional: matureAt > now,
      legacyClientsUntracked: true,
      sightings: captured?.sightings ?? 0,
      identifiedSightings: captured?.identified_sightings ?? 0,
      linkOpens: captured?.link_opens ?? 0,
      identifiedLinkOpens: captured?.identified_link_opens ?? 0,
      attempts: captured?.attempts ?? 0,
      identifiedAttempts: captured?.identified_attempts ?? 0,
      auxiliaryCaptures: captured?.auxiliary_captures ?? 0
    },
    ...conversionTotals(conversion?.weeks.get(week))
  };
}

export function withLateConversionCoverage<
  T extends {
    sightings: number;
    linkOpens: number;
    attempts: number;
    auxiliaryCaptures?: number;
  }
>(frozen: T, current: CaptureCoverage | undefined) {
  if (!current) return frozen;
  const late =
    Math.max(0, current.sightings - frozen.sightings) +
    Math.max(0, current.link_opens - frozen.linkOpens) +
    Math.max(0, current.attempts - frozen.attempts) +
    Math.max(0, current.auxiliary_captures - (frozen.auxiliaryCaptures ?? 0));
  return late ? { ...frozen, late_records: late, partial: true } : frozen;
}

/** Runs under the history advisory lock before either scrub can remove inputs. */
export async function materializeConversion(
  trx: DatabaseTransaction,
  detailCutoff: Date,
  { asOf, voiceBefore, activityBefore }: HistoryCutoffs,
  newDay: boolean
) {
  const eligible = await trx
    .selectFrom('voice_sessions')
    .select('id')
    .where('metrics_admitted_at', 'is not', null)
    .where('room_id', 'is not', null)
    .where('metrics_late', '=', false)
    .where((eb) =>
      eb.or([
        ...(voiceBefore ? [eb('joined_at', '<', voiceBefore)] : []),
        ...(activityBefore
          ? [
              eb.and([
                eb('user_id', 'is not', null),
                eb('joined_at', '<', sql<Date>`(${activityBefore}::date)::timestamp AT TIME ZONE 'Europe/Moscow'`)
              ])
            ]
          : [])
      ])
    )
    .where(sql<boolean>`metrics_voice_scrub_completed(to_jsonb(voice_sessions), ${asOf})`)
    .execute();
  if (!newDay && !eligible.length) {
    const { expiring } = await trx
      .selectNoFrom((eb) =>
        eb
          .or(
            (
              [
                'metrics_link_opens',
                'metrics_voice_attempts',
                'metrics_room_creators',
                'metrics_registration_sources'
              ] as const
            ).map((table) => eb.exists(trx.selectFrom(table).select('at').where('at', '<', detailCutoff)))
          )
          .as('expiring')
      )
      .executeTakeFirstOrThrow();
    if (!expiring) return;
  }
  const [conversion, frozen] = await Promise.all([
    readConversion(trx, asOf),
    trx
      .selectFrom('metrics_conversion_weeks')
      .select(sql<string>`to_char(week, 'YYYY-MM-DD')`.as('date'))
      .where('definition_version', '=', METRICS_DEFINITION)
      .where('frozen_at', 'is not', null)
      .execute()
  ]);
  const alreadyFrozen = new Set(frozen.map((row) => row.date));
  const removedStays = new Set(eligible.map((row) => row.id));
  const losing = new Set<number>();
  const losingRooms = new Map<string, { first: number; last: number }[]>();
  function loseRoomInput(room: string, first: number, last: number) {
    const spans = losingRooms.get(room) ?? [];
    spans.push({ first, last });
    losingRooms.set(room, spans);
  }
  for (const stay of conversion.stays) {
    if (removedStays.has(stay.id) && stay.room_id && stay.metrics_admitted_at) {
      loseRoomInput(stay.room_id, +stay.metrics_admitted_at, +(stay.metrics_left_at ?? stay.left_at));
    }
  }
  for (const attempt of conversion.attempts) {
    if (attempt.at < detailCutoff) loseRoomInput(attempt.room_id, +attempt.at, +attempt.at);
  }
  const lostCreators = new Set(conversion.creators.filter((row) => row.at < detailCutoff).map((row) => row.room_id));
  for (const { room_id: room, at } of conversion.opens) {
    if (
      at < detailCutoff ||
      lostCreators.has(room) ||
      losingRooms.get(room)?.some(({ first, last }) => first < +at + ENTRY_WINDOW_MS && last >= +at - LINK_DELAY_MS)
    ) {
      losing.add(moscowWeek(moscowDay(+at)));
    }
  }
  const current = moscowWeek(moscowDay(asOf.getTime()));
  const first = moscowWeek(moscowDay(conversion.observedFrom));
  for (let week = first; week <= current; week += 7) {
    if (alreadyFrozen.has(calendarDate(week))) continue;
    const row = conversionRow(conversion, week, asOf, moscowMidnight(week) < +detailCutoff || losing.has(week));
    await trx
      .insertInto('metrics_conversion_weeks')
      .values({ ...row, virality: JSON.stringify(row.virality) })
      .onConflict((conflict) =>
        conflict.columns(['week', 'definition_version']).doUpdateSet({
          ...row,
          virality: JSON.stringify(row.virality)
        })
      )
      .execute();
    const totals = conversion.weeks.get(week);
    if (row.frozen_at && totals) {
      for (const [field, ids] of [
        ['funnel_credit_frozen', totals.funnelCredits],
        ['room_credit_frozen', totals.roomCredits]
      ] as const) {
        if (ids.size)
          await trx
            .updateTable('metrics_strong_links')
            .set({ [field]: true })
            .where('guest_id', 'in', [...ids])
            .execute();
      }
    }
  }
}

export async function scrubConversionDetails(trx: DatabaseTransaction, cutoff: Date) {
  for (const table of [
    'metrics_link_opens',
    'metrics_voice_attempts',
    'metrics_weak_links',
    'metrics_room_creators',
    'metrics_entry_sources',
    'metrics_registration_sources',
    'metrics_guest_sightings'
  ] as const) {
    await trx.deleteFrom(table).where('at', '<', cutoff).execute();
  }
  await trx
    .deleteFrom('metrics_guest_intake_days')
    .where('day', '<', sql<Date>`${calendarDate(moscowDay(cutoff.getTime() + CONVERSION_KEEP_MS))}::date`)
    .execute();
}

export const CONVERSION_KEEP_MS = 90 * DAY_MS;
