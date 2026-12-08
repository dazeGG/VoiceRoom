import { sql } from 'kysely';
import type { EntrySource, MetricsIntake } from '@voiceroom/shared/contracts/metrics';
import { normalizeGuestId } from '@voiceroom/shared/validation';
import type { Database } from '../../platform/db/kysely.ts';
import { lockKeys, lockXact } from '../../platform/db/locks.ts';
import { calendarDate, moscowDay, moscowWeek } from './metrics-calendar.policy.ts';
import { ENTRY_WINDOW_MS } from './metrics-conversion.policy.ts';
import type { PersonNamespace } from './metrics-activity.policy.ts';

export type MetricsPerson = { namespace: PersonNamespace; person_id: string };

export function metricsPerson(accountId: string | null, guestId: unknown): MetricsPerson | null {
  if (accountId) return { namespace: 'account', person_id: accountId };
  const id = normalizeGuestId(guestId);
  return id ? { namespace: 'guest', person_id: id } : null;
}

async function observe(
  db: Database,
  person: MetricsPerson,
  at: Date,
  inherited?: { first: Date; voice: Date | null; last: Date; partial: boolean }
) {
  const first = inherited?.first ?? at;
  const last = inherited?.last && inherited.last > at ? inherited.last : at;
  const registeredAt = inherited && person.namespace === 'account' ? at : null;
  await db
    .insertInto('metrics_person_milestones')
    .values({
      ...person,
      first_seen_at: first,
      first_voice_at: inherited?.voice ?? null,
      last_seen_at: last,
      registered_at: registeredAt,
      source_from: first,
      source_through: last,
      coverage_partial: inherited?.partial ?? true
    })
    .onConflict((conflict) =>
      conflict.columns(['namespace', 'person_id']).doUpdateSet({
        first_seen_at: sql`least(metrics_person_milestones.first_seen_at, excluded.first_seen_at)`,
        first_voice_at: sql`least(metrics_person_milestones.first_voice_at, excluded.first_voice_at)`,
        registered_at: sql`least(metrics_person_milestones.registered_at, excluded.registered_at)`,
        last_seen_at: sql`greatest(metrics_person_milestones.last_seen_at, excluded.last_seen_at)`,
        source_from: sql`least(metrics_person_milestones.source_from, excluded.source_from)`,
        source_through: sql`greatest(metrics_person_milestones.source_through, excluded.source_through)`,
        coverage_partial: sql`metrics_person_milestones.coverage_partial OR excluded.coverage_partial`
      })
    )
    .execute();
}

function activeAccount(db: Database, id: string) {
  return db
    .selectFrom('users')
    .select('id')
    .where('id', '=', id)
    .where('deleted_at', 'is', null)
    .forShare()
    .executeTakeFirst();
}

async function erasedAfter(db: Database, guestId: string, at: Date): Promise<boolean> {
  const marker = await db
    .selectFrom('metrics_guest_erasures')
    .select('erased_at')
    .where('guest_hash', '=', sql<Buffer>`sha256(convert_to(${guestId}, 'UTF8'))`)
    .where('erased_at', '>', at)
    .executeTakeFirst();
  return Boolean(marker);
}

function coverageWeek(at: Date) {
  return calendarDate(moscowWeek(moscowDay(at.getTime())));
}

function markCapture(db: Database, at: Date) {
  return db
    .insertInto('metrics_conversion_coverage')
    .values({ week: coverageWeek(at), first_at: at })
    .onConflict((conflict) =>
      conflict.column('week').doUpdateSet({
        first_at: sql`least(metrics_conversion_coverage.first_at, excluded.first_at)`
      })
    )
    .execute();
}

export function recordConversionIntake(
  db: Database,
  person: MetricsPerson | null,
  input: MetricsIntake,
  validRoomId: string,
  at: Date
) {
  return db.transaction().execute(async (trx) => {
    await lockXact(trx, lockKeys.metricsHistory);
    if (person?.namespace === 'account' && !(await activeAccount(trx, person.person_id))) return;
    if (person?.namespace === 'guest' && (await erasedAfter(trx, person.person_id, at))) return;
    if (input.kind === 'sighting') {
      if (person) {
        await observe(trx, person, at);
        if (input.source) {
          const source: EntrySource = input.source === 'invite' && !validRoomId ? 'unknown' : input.source;
          await trx
            .insertInto('metrics_entry_sources')
            .values({ ...person, at, source })
            .onConflict((conflict) => conflict.doNothing())
            .execute();
        }
      }
      await countIntake(trx, at, 'sighting', Boolean(person));
    }
    if (!validRoomId) return;
    if (input.kind === 'voice_attempt') {
      if (person) {
        await trx
          .insertInto('metrics_voice_attempts')
          .values({ ...person, room_id: validRoomId, at })
          .onConflict((conflict) => conflict.doNothing())
          .execute();
      }
      await countIntake(trx, at, 'attempt', Boolean(person));
      return;
    }
    if (person) {
      const firstInWindow = await trx
        .selectFrom('metrics_link_opens')
        .select('at')
        .where('namespace', '=', person.namespace)
        .where('person_id', '=', person.person_id)
        .where('room_id', '=', validRoomId)
        .where('at', '>', new Date(at.getTime() - ENTRY_WINDOW_MS))
        .executeTakeFirst();
      if (firstInWindow) return;
      await trx
        .insertInto('metrics_link_opens')
        .values({ ...person, room_id: validRoomId, at })
        .onConflict((conflict) => conflict.doNothing())
        .execute();
      if (input.kind === 'link_open') await observe(trx, person, at);
    }
    await countIntake(trx, at, 'link', Boolean(person));
  });
}

function countIntake(db: Database, at: Date, kind: 'sighting' | 'attempt' | 'link', identified: boolean) {
  const [total, known] = (
    {
      sighting: ['sightings', 'identified_sightings'],
      attempt: ['attempts', 'identified_attempts'],
      link: ['link_opens', 'identified_link_opens']
    } as const
  )[kind];
  return db
    .insertInto('metrics_conversion_coverage')
    .values({ week: coverageWeek(at), first_at: at, [total]: 1, [known]: Number(identified) })
    .onConflict((conflict) =>
      conflict.column('week').doUpdateSet((eb) => ({
        first_at: sql`least(metrics_conversion_coverage.first_at, excluded.first_at)`,
        [total]: eb(`metrics_conversion_coverage.${total}`, '+', 1),
        [known]: eb(`metrics_conversion_coverage.${known}`, '+', Number(identified))
      }))
    )
    .execute();
}

/** Called inside a savepoint in the transaction that creates the account. */
export async function captureRegistration(
  db: Database,
  accountId: string,
  guestId: string,
  at: Date
): Promise<boolean> {
  const guest = guestId
    ? await db
        .selectFrom('metrics_person_milestones')
        .selectAll()
        .where('namespace', '=', 'guest')
        .where('person_id', '=', guestId)
        .executeTakeFirst()
    : undefined;
  const stays = guestId
    ? await db
        .selectFrom('voice_sessions')
        .select((eb) => [
          sql<Date | null>`min(coalesce(metrics_admitted_at, joined_at))`.as('first'),
          eb.fn.max('left_at').as('last')
        ])
        .where('guest_id', '=', guestId)
        .where('user_id', 'is', null)
        .where('joined_at', '<=', at)
        .where((eb) => eb.or([eb('metrics_admission_tracked', '=', false), eb('metrics_admitted_at', 'is not', null)]))
        .executeTakeFirst()
    : undefined;

  let claimed = false;
  if (guest || stays?.first) {
    const link = await db
      .insertInto('metrics_strong_links')
      .values({ guest_id: guestId, account_id: accountId, at })
      .onConflict((conflict) => conflict.column('guest_id').doNothing())
      .returning('guest_id')
      .executeTakeFirst();
    claimed = Boolean(link);
  }

  if (claimed) {
    const first = earlier(guest?.first_seen_at, stays?.first) ?? at;
    const voice = earlier(guest?.first_voice_at, stays?.first);
    await observe(db, { namespace: 'account', person_id: accountId }, at, {
      first,
      voice,
      last: later(stays?.last, guest?.last_seen_at) ?? at,
      partial: guest?.coverage_partial ?? true
    });
  }

  const source = claimed
    ? await db
        .selectFrom('metrics_entry_sources')
        .select('source')
        .where('namespace', '=', 'guest')
        .where('person_id', '=', guestId)
        .where('at', '>=', new Date(at.getTime() - ENTRY_WINDOW_MS))
        .where('at', '<=', at)
        .orderBy('at')
        .limit(1)
        .executeTakeFirst()
    : undefined;
  await db
    .insertInto('metrics_registration_sources')
    .values({ account_id: accountId, at, source: source?.source ?? 'unknown' })
    .execute();
  await markCapture(db, at);
  return claimed;
}

function earlier(a?: Date | null, b?: Date | null): Date | null {
  return a && b ? (a < b ? a : b) : (a ?? b ?? null);
}

function later(a?: Date | null, b?: Date | null): Date | null {
  return a && b ? (a > b ? a : b) : (a ?? b ?? null);
}

export function recordWeakLink(db: Database, guestId: string, accountId: string, at: Date) {
  return db.transaction().execute(async (trx) => {
    await lockXact(trx, lockKeys.metricsHistory);
    if (!(await activeAccount(trx, accountId)) || (await erasedAfter(trx, guestId, at))) return;
    await trx
      .insertInto('metrics_weak_links')
      .values({ guest_id: guestId, account_id: accountId, at })
      .onConflict((conflict) => conflict.doNothing())
      .execute();
  });
}

export function recordRoomCreator(db: Database, roomId: string, person: MetricsPerson | null, at: Date) {
  return db.transaction().execute(async (trx) => {
    await lockXact(trx, lockKeys.metricsHistory);
    if (person?.namespace === 'account' && !(await activeAccount(trx, person.person_id))) return;
    if (person?.namespace === 'guest' && (await erasedAfter(trx, person.person_id, at))) return;
    await trx
      .insertInto('metrics_room_creators')
      .values({ room_id: roomId, namespace: person?.namespace ?? null, person_id: person?.person_id ?? null, at })
      .onConflict((conflict) => conflict.column('room_id').doNothing())
      .execute();
    await markCapture(trx, at);
  });
}

export async function eraseGuestConversion(db: Database, guestId: string) {
  await db.deleteFrom('metrics_link_opens').where('namespace', '=', 'guest').where('person_id', '=', guestId).execute();
  await db
    .deleteFrom('metrics_voice_attempts')
    .where('namespace', '=', 'guest')
    .where('person_id', '=', guestId)
    .execute();
  await db
    .deleteFrom('metrics_entry_sources')
    .where('namespace', '=', 'guest')
    .where('person_id', '=', guestId)
    .execute();
  await db
    .deleteFrom('metrics_room_creators')
    .where('namespace', '=', 'guest')
    .where('person_id', '=', guestId)
    .execute();
  await db.deleteFrom('metrics_weak_links').where('guest_id', '=', guestId).execute();
  const link = await db
    .deleteFrom('metrics_strong_links')
    .where('guest_id', '=', guestId)
    .returning('account_id')
    .executeTakeFirst();
  if (link) {
    await db.deleteFrom('metrics_registration_sources').where('account_id', '=', link.account_id).execute();
    await db
      .updateTable('metrics_person_milestones')
      .set({
        first_seen_at: sql`coalesce(registered_at, first_seen_at)`,
        source_from: sql`coalesce(registered_at, source_from)`,
        first_voice_at: sql`account_first_voice_at`
      })
      .where('namespace', '=', 'account')
      .where('person_id', '=', link.account_id)
      .execute();
  }
}
