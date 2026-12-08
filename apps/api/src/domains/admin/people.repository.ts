import { createHash } from 'node:crypto';
import { sql } from 'kysely';
import { OFFICIAL_ACCOUNT_ID } from '@voiceroom/shared/official-account';
import type { PeoplePage, PeopleQuery, PersonDetail } from '@voiceroom/shared/contracts/metrics';
import type { Database } from '../../platform/db/kysely.ts';
import { voiceActivityDays } from './metrics-activity.policy.ts';
import {
  calendarDate,
  DAY_MS,
  moscowDay,
  moscowMidnight,
  moscowWeek,
  VOICE_COVERAGE_START
} from './metrics-calendar.policy.ts';
import { readHistory } from './metrics-history.repository.ts';

type Summary = PeoplePage['items'][number];
type PersonRow = {
  id: string;
  ref: string;
  kind: PeopleQuery['kind'];
  account_name: string | null;
  voice_name: string | null;
  account_ref: string | null;
  first_seen: Date;
  last_seen: Date;
  first_voice: Date | null;
  registered: Date | null;
  source_from: Date;
  source_through: Date;
  partial: boolean;
};

function opaque(namespace: string, id: ReturnType<typeof sql.ref>, secret: string) {
  return sql<string>`'person-' || encode(sha256(convert_to(${namespace} || ':' || ${id} || ':' || ${secret}, 'UTF8')), 'hex')`;
}

function identity(row: Pick<PersonRow, 'ref' | 'kind' | 'account_name'>) {
  return {
    ref: row.ref,
    kind: row.kind,
    label: row.account_name ?? row.ref.slice(7, 17)
  };
}

function project(row: PersonRow, cutoff: Date): PersonDetail['person'] {
  return {
    ...identity(row),
    voiceName: row.voice_name,
    accountRef: row.account_ref,
    firstSeenAt: row.first_seen.toISOString(),
    lastSeenAt: row.last_seen.toISOString(),
    firstVoiceAt: row.first_voice?.toISOString() ?? null,
    registeredAt: row.registered?.toISOString() ?? null,
    sourceFrom: row.source_from.toISOString(),
    sourceThrough: row.source_through.toISOString(),
    partial: row.partial,
    expired: row.last_seen < cutoff
  };
}

type PeopleWindow = { asOf: Date; cutoff: Date; secret: string };

function observations(kind: PeopleQuery['kind'], { asOf, cutoff, secret }: PeopleWindow, ref?: string) {
  const account = kind === 'account';
  const person = (column: string) => (ref ? sql`AND ${opaque(kind, sql.ref(column), secret)} = ${ref}` : sql``);
  const identity = sql.ref(account ? 'v.user_id' : 'v.guest_id');
  const confirmed = sql<Date>`coalesce(v.metrics_admitted_at, v.joined_at)`;
  const firstConnectedDay = new Date(
    moscowMidnight(moscowDay(cutoff.getTime())) < cutoff.getTime() ? cutoff.getTime() + DAY_MS : cutoff.getTime()
  );
  const initialAccounts = account
    ? sql`
    UNION ALL SELECT u.id, u.created_at, u.created_at, NULL, u.created_at, u.created_at, u.created_at,
      u.created_at < ${new Date(VOICE_COVERAGE_START)}
    FROM users u WHERE u.deleted_at IS NULL AND u.created_at <= ${asOf} AND u.id <> ${OFFICIAL_ACCOUNT_ID}
      ${person('u.id')}
    UNION ALL SELECT d.user_id, d.day::timestamp AT TIME ZONE 'Europe/Moscow',
      d.day::timestamp AT TIME ZONE 'Europe/Moscow', NULL, NULL,
      d.day::timestamp AT TIME ZONE 'Europe/Moscow', d.day::timestamp AT TIME ZONE 'Europe/Moscow', true
    FROM user_activity_days d WHERE d.day >= (${firstConnectedDay} AT TIME ZONE 'Europe/Moscow')::date
      AND d.day <= (${asOf} AT TIME ZONE 'Europe/Moscow')::date
      ${person('d.user_id')}
  `
    : sql``;
  return sql`
    WITH recent_voice AS (
      SELECT ${identity}::text AS person_id, ${confirmed} AS first_voice, coalesce(v.metrics_left_at, v.left_at) AS left_at,
        v.guest_name, (NOT v.metrics_admission_tracked) AS partial
      FROM voice_sessions v
      LEFT JOIN rooms r ON r.id = v.room_id
      WHERE ${identity} IS NOT NULL AND v.joined_at >= ${cutoff} AND v.left_at <= ${asOf}
        ${person(account ? 'v.user_id' : 'v.guest_id')}
        AND (NOT v.metrics_admission_tracked OR v.metrics_admitted_at IS NOT NULL)
        AND coalesce(v.metrics_room_kind, r.kind, v.room_kind, '') <> 'meet'
    ), sightings AS (
      SELECT person_id, first_seen_at AS first_seen, last_seen_at AS last_seen, first_voice_at AS first_voice,
        registered_at AS registered, source_from, source_through, coverage_partial AS partial
      FROM metrics_person_milestones WHERE namespace = ${kind} AND first_seen_at <= ${asOf}
        ${person('person_id')}
      UNION ALL SELECT person_id, min(first_voice), max(left_at), min(first_voice), NULL, min(first_voice),
        max(left_at), bool_or(partial)
      FROM recent_voice GROUP BY person_id
      UNION ALL SELECT person_id, min(at), max(at), NULL, NULL, min(at), max(at), true
      FROM metrics_room_creators WHERE namespace = ${kind} AND person_id IS NOT NULL AND at >= ${cutoff} AND at <= ${asOf}
      ${person('person_id')}
      GROUP BY person_id
      ${
        account
          ? sql``
          : sql`UNION ALL SELECT guest_id::text, min(at), max(at), NULL, NULL, min(at), max(at), true
        FROM metrics_guest_messages WHERE at >= ${cutoff} AND at <= ${asOf} ${person('guest_id')} GROUP BY guest_id
        UNION ALL SELECT guest_id::text, greatest(first_seen_at, ${cutoff}), at, NULL, NULL,
          greatest(first_seen_at, ${cutoff}), at, true
        FROM metrics_guest_sightings WHERE at >= ${cutoff} AND at <= ${asOf} ${person('guest_id')}`
      }
      ${initialAccounts}
    ), milestones AS (
      SELECT person_id, min(first_seen) AS first_seen, max(last_seen) AS last_seen, min(first_voice) AS first_voice,
        min(registered) AS registered, min(source_from) AS source_from, max(source_through) AS source_through,
        bool_or(partial) AS partial
      FROM sightings GROUP BY person_id
    ), people AS (
      SELECT m.person_id AS id, ${opaque(kind, sql.ref('m.person_id'), secret)} AS ref, ${kind} AS kind,
        ${account ? sql`coalesce(nullif(u.display_name, ''), u.login)` : sql`NULL`} AS account_name,
        ${
          ref && !account
            ? sql`CASE WHEN u.id IS NULL THEN (
          SELECT guest_name FROM recent_voice v WHERE v.person_id = m.person_id
            AND nullif(v.guest_name, '') IS NOT NULL ORDER BY v.left_at DESC, v.guest_name LIMIT 1
        ) END`
            : sql`NULL`
        } AS voice_name,
        CASE WHEN u.id IS NOT NULL THEN ${opaque('account', sql.ref('u.id'), secret)} END AS account_ref,
        m.first_seen, m.last_seen, m.first_voice, m.registered, m.source_from, m.source_through, m.partial
      FROM milestones m
      ${
        account
          ? sql`
        INNER JOIN users u ON u.id = m.person_id AND u.deleted_at IS NULL AND u.id <> ${OFFICIAL_ACCOUNT_ID}
      `
          : sql`
        LEFT JOIN metrics_strong_links l ON l.guest_id::text = m.person_id AND l.at <= ${asOf}
        LEFT JOIN users u ON u.id = l.account_id AND u.deleted_at IS NULL AND u.id <> ${OFFICIAL_ACCOUNT_ID}
      `
      }
    )
  `;
}

export async function listPeople(db: Database, query: PeopleQuery, window: PeopleWindow, from: Date, through: Date) {
  const { kind, filter } = query;
  const offset = Number(query.offset ?? 0);
  const limit = Number(query.limit ?? 25);
  const extra =
    filter === 'voice'
      ? sql`AND first_voice IS NOT NULL`
      : filter === 'linked' && kind === 'guest'
        ? sql`AND account_ref IS NOT NULL`
        : sql``;
  const { rows } = await sql<Pick<PersonRow, 'ref' | 'kind' | 'account_name' | 'first_seen' | 'last_seen'>>`
    ${observations(kind, window)}
    SELECT ref, kind, account_name, first_seen, last_seen
    FROM people WHERE last_seen >= ${from} AND last_seen < ${through} ${extra}
    ORDER BY last_seen DESC, ref LIMIT ${limit + 1} OFFSET ${offset}
  `.execute(db);
  return {
    items: rows.slice(0, limit).map((row): Summary => {
      const lastSeen = moscowDay(+row.last_seen);
      const age = moscowDay(+window.asOf) - lastSeen;
      return {
        ...identity(row),
        firstSeenWeek: calendarDate(moscowWeek(moscowDay(+row.first_seen))),
        lastSeenDate: calendarDate(lastSeen),
        activity: age < 7 ? 'within_7_days' : age < 30 ? 'within_30_days' : 'older'
      };
    }),
    nextOffset: rows.length > limit && offset + limit <= 10000 ? offset + limit : null
  };
}

async function findPerson(db: Database, ref: string, kind: PeopleQuery['kind'], window: PeopleWindow) {
  const { rows } =
    await sql<PersonRow>`${observations(kind, window, ref)} SELECT * FROM people WHERE ref = ${ref}`.execute(db);
  return rows[0];
}

export async function readPerson(db: Database, ref: string, window: PeopleWindow) {
  const row = (await findPerson(db, ref, 'guest', window)) ?? (await findPerson(db, ref, 'account', window));
  if (!row) return null;
  const { cutoff, asOf, secret } = window;
  const person = project(row, cutoff);
  const actions: PersonDetail['actions'] = {
    voice: 0,
    message: 0,
    reaction: 0,
    call_placed: 0,
    call_answered: 0,
    room_created: 0
  };
  const roomTimes = new Map<string, number>();
  const remember = (room: string, at: number) => roomTimes.set(room, Math.max(at, roomTimes.get(room) ?? -Infinity));

  if (!person.expired) {
    const [history, touches] = await Promise.all([
      readHistory(db, asOf, { detailFrom: cutoff, person: { namespace: row.kind, id: row.id } }),
      db
        .selectFrom('metrics_link_opens')
        .select(['room_id', 'at'])
        .where('namespace', '=', row.kind)
        .where('person_id', '=', row.id)
        .where('at', '>=', cutoff)
        .where('at', '<=', asOf)
        .unionAll(
          db
            .selectFrom('metrics_voice_attempts')
            .select(['room_id', 'at'])
            .where('namespace', '=', row.kind)
            .where('person_id', '=', row.id)
            .where('at', '>=', cutoff)
            .where('at', '<=', asOf)
        )
        .unionAll(
          db
            .selectFrom('metrics_room_creators')
            .select(['room_id', 'at'])
            .where('namespace', '=', row.kind)
            .where('person_id', '=', row.id)
            .where('at', '>=', cutoff)
            .where('at', '<=', asOf)
        )
        .execute()
    ]);
    for (const action of history.actions) actions[action.action]++;
    for (const stay of history.stays) {
      if (stay.kind === 'meet') continue;
      if (voiceActivityDays(stay)) actions.voice++;
      if (stay.room) remember(stay.room, stay.left);
    }
    for (const { room_id, at } of touches) remember(room_id, at.getTime());
  }
  const rooms = [...roomTimes]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 8)
    .map(([id, at]) => ({
      ref: createHash('sha256').update(`room:${id}:${secret}`).digest('hex').slice(0, 12),
      lastAt: new Date(at).toISOString()
    }));
  return { person, detailFrom: cutoff.toISOString(), actions, rooms };
}

export async function resolveAccountRef(db: Database, ref: string, secret: string) {
  const account = await db
    .selectFrom('users')
    .select('id')
    .where('deleted_at', 'is', null)
    .where(opaque('account', sql.ref('id'), secret), '=', ref)
    .executeTakeFirst();
  return account?.id ?? null;
}
